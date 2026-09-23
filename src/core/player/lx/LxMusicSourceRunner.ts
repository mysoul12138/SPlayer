/**
 * 落雪音乐 (LX Music) 音源脚本执行器
 * 1. 解析脚本元信息 2. Worker 隔离执行 3. 模拟 globalThis.lx API 4. 处理初始化与解析请求
 */
import type {
  LxInitedData,
  LxMusicInfo,
  LxQuality,
  LxScriptInfo,
  LxSourceConfig,
  LxSourceKey,
} from "@/types/lxMusic";
import { LX_HTTP_CANCEL_CHANNEL, LX_HTTP_CHANNEL } from "@/types/shared";
import { isElectron } from "@/utils/env";
import LxSandboxWorker from "./lxScriptSandbox.worker?worker";

type WorkerInitializeMessage = {
  type: "initialize";
  script: string;
  scriptInfo: LxScriptInfo;
};

type WorkerInvokeMessage = {
  type: "invoke-request";
  callId: string;
  payload: any;
};

type WorkerHttpResponseMessage = {
  type: "http-response";
  requestId: string;
  response: any;
  body: any;
  error?: string;
};

type RunnerToWorkerMessage =
  | WorkerInitializeMessage
  | WorkerInvokeMessage
  | WorkerHttpResponseMessage;

type WorkerInitializedMessage = {
  type: "initialized";
  data: LxInitedData;
};

type WorkerScriptErrorMessage = {
  type: "script-error";
  message: string;
};

type WorkerInvokeResultMessage = {
  type: "invoke-result";
  callId: string;
  result: any;
};

type WorkerInvokeErrorMessage = {
  type: "invoke-error";
  callId: string;
  message: string;
};

type WorkerHttpRequestMessage = {
  type: "http-request";
  requestId: string;
  url: string;
  options: any;
};

type WorkerLogMessage = {
  type: "log";
  level: "log" | "warn" | "error" | "info";
  args: any[];
};

type WorkerToRunnerMessage =
  | WorkerInitializedMessage
  | WorkerScriptErrorMessage
  | WorkerInvokeResultMessage
  | WorkerInvokeErrorMessage
  | WorkerHttpRequestMessage
  | WorkerLogMessage;

type PendingInvocation = {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timeoutId: number;
};

/**
 * 解析脚本头部注释中的元信息
 */
export const parseScriptInfo = (script: string): LxScriptInfo => {
  const info: LxScriptInfo = {
    name: "未知音源",
    rawScript: script,
  };

  const headerMatch = script.match(/^\/\*+[\s\S]*?\*\//);
  if (!headerMatch) {
    console.warn("[parseScriptInfo] 未找到脚本头部注释块");
    return info;
  }

  const header = headerMatch[0];
  const pick = (tag: string) => {
    const m = header.match(new RegExp(`@${tag}\\s+(.+?)(?:\\r?\\n|\\*\\/)`));
    return m ? m[1].trim().replace(/^\*\s*/, "") : undefined;
  };

  const name = pick("name");
  if (name) {
    info.name = name;
  } else {
    console.warn("[parseScriptInfo] 未找到 @name 标签");
  }
  info.description = pick("description");
  info.version = pick("version");
  info.author = pick("author");
  info.homepage = pick("homepage");

  return info;
};

/**
 * 落雪音源脚本执行器（单个脚本一个实例，Worker 隔离执行）
 */
export class LxMusicSourceRunner {
  private script: string;
  private scriptInfo: LxScriptInfo;
  private sources: Partial<Record<LxSourceKey, LxSourceConfig>> = {};
  private initialized = false;
  private initPromise: Promise<LxInitedData> | null = null;

  private worker: Worker | null = null;
  private pendingInvocations = new Map<string, PendingInvocation>();
  private pendingHttpCancels = new Map<string, () => void>();
  private callSequence = 0;

  private initResolver: ((data: LxInitedData) => void) | null = null;
  private initRejecter: ((error: Error) => void) | null = null;
  private initTimeoutId: number | null = null;

  /** 兜底：脚本返回 undefined 时使用最后一次 HTTP 响应里的 url */
  private lastMusicUrl: string | null = null;

  constructor(script: string) {
    this.script = script;
    this.scriptInfo = parseScriptInfo(script);
  }

  /** 获取脚本元信息 */
  getScriptInfo(): LxScriptInfo {
    return this.scriptInfo;
  }

  /** 获取脚本声明的音源列表 */
  getSources(): Partial<Record<LxSourceKey, LxSourceConfig>> {
    return this.sources;
  }

  /** 懒创建沙箱 Worker */
  private ensureWorker(): Worker {
    if (this.worker) {
      return this.worker;
    }

    const worker = new LxSandboxWorker();

    worker.onmessage = (event: MessageEvent<WorkerToRunnerMessage>) => {
      this.handleWorkerMessage(event.data);
    };
    worker.onerror = (event) => {
      const message = event.message || "脚本 Worker 运行错误";
      console.error("[LxMusicRunner] Worker error:", message);
      this.rejectInitialization(new Error(message));
      this.rejectAllInvocations(new Error(message));
    };

    this.worker = worker;
    return worker;
  }

  private clearInitState() {
    this.initResolver = null;
    this.initRejecter = null;
    if (this.initTimeoutId) {
      clearTimeout(this.initTimeoutId);
      this.initTimeoutId = null;
    }
  }

  private rejectInitialization(error: Error) {
    if (this.initRejecter) {
      this.initRejecter(error);
    }
    this.clearInitState();
    this.initPromise = null;
  }

  private resolveInitialization(data: LxInitedData) {
    if (this.initResolver) {
      this.initResolver(data);
    }
    this.clearInitState();
  }

  private rejectAllInvocations(error: Error) {
    this.pendingInvocations.forEach((pending) => {
      clearTimeout(pending.timeoutId);
      pending.reject(error);
    });
    this.pendingInvocations.clear();
  }

  private settleInvocationResult(callId: string, result: any) {
    const pending = this.pendingInvocations.get(callId);
    if (!pending) return;
    clearTimeout(pending.timeoutId);
    this.pendingInvocations.delete(callId);
    pending.resolve(result);
  }

  private settleInvocationError(callId: string, message: string) {
    const pending = this.pendingInvocations.get(callId);
    if (!pending) return;
    clearTimeout(pending.timeoutId);
    this.pendingInvocations.delete(callId);
    pending.reject(new Error(message));
  }

  private postToWorker(message: RunnerToWorkerMessage) {
    const worker = this.ensureWorker();
    worker.postMessage(message);
  }

  /** 处理 Worker 回传消息 */
  private handleWorkerMessage(message: WorkerToRunnerMessage) {
    switch (message.type) {
      case "initialized":
        this.sources = message.data.sources;
        this.initialized = true;
        console.log("[LxMusicRunner] 初始化成功:", message.data.sources);
        this.resolveInitialization(message.data);
        break;

      case "script-error":
        console.error("[LxMusicRunner] 脚本初始化失败:", message.message);
        this.rejectInitialization(new Error(message.message));
        break;

      case "http-request":
        this.handleWorkerHttpRequest(message);
        break;

      case "invoke-result":
        this.settleInvocationResult(message.callId, message.result);
        break;

      case "invoke-error":
        this.settleInvocationError(message.callId, message.message);
        break;

      case "log":
        if (message.level === "error") {
          console.error("[LxScript]", ...message.args);
        } else if (message.level === "warn") {
          console.warn("[LxScript]", ...message.args);
        } else if (message.level === "info") {
          console.info("[LxScript]", ...message.args);
        } else {
          console.log("[LxScript]", ...message.args);
        }
        break;

      default:
        break;
    }
  }

  private handleWorkerHttpRequest(message: WorkerHttpRequestMessage) {
    const cancel = this.handleHttpRequest(
      message.url,
      message.options,
      (error: Error | null, response: any, body: any) => {
        this.pendingHttpCancels.delete(message.requestId);

        if (body && typeof body.url === "string") {
          this.lastMusicUrl = body.url;
        }

        this.postToWorker({
          type: "http-response",
          requestId: message.requestId,
          response,
          body,
          error: error?.message,
        });
      },
    );

    this.pendingHttpCancels.set(message.requestId, cancel);
  }

  /** 把解析请求转发进沙箱并等待结果，带超时保护 */
  private async invokeRequest(payload: any, timeoutMs = 20000): Promise<any> {
    if (!this.initialized) {
      throw new Error("脚本尚未初始化");
    }

    const callId = `call_${Date.now()}_${this.callSequence++}`;
    return await new Promise((resolve, reject) => {
      const timeoutId = window.setTimeout(() => {
        this.pendingInvocations.delete(callId);
        reject(new Error("脚本请求超时"));
      }, timeoutMs);

      this.pendingInvocations.set(callId, { resolve, reject, timeoutId });

      this.postToWorker({ type: "invoke-request", callId, payload });
    });
  }

  /** 初始化执行器（等待脚本 lx.send(inited)） */
  async initialize(): Promise<LxInitedData> {
    if (this.initPromise) return this.initPromise;
    if (this.initialized) {
      return { openDevTools: false, sources: this.sources };
    }

    this.initPromise = new Promise<LxInitedData>((resolve, reject) => {
      this.initResolver = resolve;
      this.initRejecter = reject;
      this.initTimeoutId = window.setTimeout(() => {
        this.rejectInitialization(new Error("脚本初始化超时（10 秒内未调用 lx.send(inited)）"));
      }, 10000);
    });

    this.postToWorker({
      type: "initialize",
      script: this.script,
      scriptInfo: this.scriptInfo,
    });

    return this.initPromise;
  }

  /** 处理 HTTP 请求：Electron 下走主进程代理绕过 CORS，否则回退浏览器 fetch */
  private handleHttpRequest(
    url: string,
    options: any,
    callback: (err: Error | null, resp: any, body: any) => void,
  ): () => void {
    console.log(`[LxMusicRunner] HTTP 请求: ${options.method || "GET"} ${url}`);

    const timeout = options.timeout || 30000;
    const requestId = `lx_http_${Date.now()}_${Math.random().toString(36).substring(7)}`;

    if (isElectron && window.electron?.ipcRenderer) {
      window.electron.ipcRenderer
        .invoke(LX_HTTP_CHANNEL, { url, options: { ...options, timeout }, requestId })
        .then((response: any) => {
          callback(null, response, response?.body);
        })
        .catch((error: Error) => {
          callback(error, null, null);
        });

      return () => {
        void window.electron.ipcRenderer.invoke(LX_HTTP_CANCEL_CHANNEL, requestId).catch(() => {
          // ignore
        });
      };
    }

    const controller = new AbortController();
    const fetchOptions: RequestInit = {
      method: options.method || "GET",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        ...options.headers,
      },
      signal: controller.signal,
      mode: "cors",
      credentials: "omit",
    };

    if (options.body) {
      fetchOptions.body = options.body;
    } else if (options.form) {
      fetchOptions.body = new URLSearchParams(options.form);
      fetchOptions.headers = {
        ...fetchOptions.headers,
        "Content-Type": "application/x-www-form-urlencoded",
      };
    } else if (options.formData) {
      const formData = new FormData();
      for (const [key, value] of Object.entries(options.formData)) {
        formData.append(key, value as string);
      }
      fetchOptions.body = formData;
    }

    const timeoutId = window.setTimeout(() => {
      controller.abort();
    }, timeout);

    fetch(url, fetchOptions)
      .then(async (response) => {
        clearTimeout(timeoutId);
        const rawBody = await response.text();

        let parsedBody: any = rawBody;
        const contentType = response.headers.get("content-type") || "";
        if (
          contentType.includes("application/json") ||
          rawBody.startsWith("{") ||
          rawBody.startsWith("[")
        ) {
          try {
            parsedBody = JSON.parse(rawBody);
          } catch {
            // 保留原始文本
          }
        }

        callback(
          null,
          {
            statusCode: response.status,
            headers: Object.fromEntries(response.headers.entries()),
            body: parsedBody,
          },
          parsedBody,
        );
      })
      .catch((error) => {
        clearTimeout(timeoutId);
        callback(error, null, null);
      });

    return () => controller.abort();
  }

  /** 获取音乐播放 URL */
  async getMusicUrl(
    source: LxSourceKey,
    musicInfo: LxMusicInfo,
    quality: LxQuality,
  ): Promise<string> {
    if (!this.initialized) {
      await this.initialize();
    }

    const sourceConfig = this.sources[source];
    if (!sourceConfig) {
      throw new Error(`脚本不支持音源: ${source}`);
    }

    if (!sourceConfig.actions.includes("musicUrl")) {
      throw new Error(`音源 ${source} 不支持获取音乐 URL`);
    }

    // 音质回退：按高到低取脚本支持的最高音质
    let targetQuality = quality;
    if (!sourceConfig.qualitys.includes(quality)) {
      const qualityPriority: LxQuality[] = ["flac24bit", "flac", "320k", "128k"];
      for (const q of qualityPriority) {
        if (sourceConfig.qualitys.includes(q)) {
          targetQuality = q;
          break;
        }
      }
    }

    try {
      const result = await this.invokeRequest({
        source,
        action: "musicUrl",
        info: {
          type: targetQuality,
          musicInfo,
        },
      });

      let url: string | undefined;
      if (typeof result === "string") {
        url = result;
      } else if (result && typeof result === "object") {
        url = result.url || result.data || result;
      }

      if (typeof url !== "string" || !url) {
        if (this.lastMusicUrl) {
          url = this.lastMusicUrl;
          this.lastMusicUrl = null;
        } else {
          throw new Error(result?.message || result?.msg || "获取音乐 URL 失败");
        }
      }

      return url;
    } catch (error) {
      console.error("[LxMusicRunner] 获取音乐 URL 失败:", error);
      throw error;
    }
  }

  /** 是否已初始化 */
  isInitialized(): boolean {
    return this.initialized;
  }

  /** 销毁执行器，释放 Worker */
  dispose() {
    this.pendingHttpCancels.forEach((cancel) => {
      try {
        cancel();
      } catch {
        // ignore
      }
    });
    this.pendingHttpCancels.clear();

    this.rejectAllInvocations(new Error("执行器已销毁"));
    this.clearInitState();

    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }

    this.initialized = false;
    this.initPromise = null;
    this.sources = {};
    this.lastMusicUrl = null;
  }
}

// 全局单例
let runnerInstance: LxMusicSourceRunner | null = null;

/** 获取当前落雪音源执行器 */
export const getLxMusicRunner = (): LxMusicSourceRunner | null => {
  return runnerInstance;
};

/** 设置落雪音源执行器实例（替换时销毁旧的） */
export const setLxMusicRunner = (runner: LxMusicSourceRunner | null): void => {
  if (runnerInstance && runnerInstance !== runner) {
    runnerInstance.dispose();
  }
  runnerInstance = runner;
};

/** 用脚本内容重建执行器并完成初始化 */
export const initLxMusicRunner = async (script: string): Promise<LxMusicSourceRunner> => {
  if (runnerInstance) {
    runnerInstance.dispose();
  }

  const runner = new LxMusicSourceRunner(script);
  await runner.initialize();

  runnerInstance = runner;
  return runner;
};
