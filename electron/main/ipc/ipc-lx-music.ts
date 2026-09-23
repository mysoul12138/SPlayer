// 落雪音源 HTTP 代理 IPC：脚本网络请求转发到主进程执行，绕过渲染进程 CORS
import { ipcMain } from "electron";
import type { LxHttpRequest, LxHttpResponse } from "@shared";
import { LX_HTTP_CANCEL_CHANNEL, LX_HTTP_CHANNEL } from "@shared";
import { processLog } from "../logger";

// 进行中的请求取消控制器
const abortControllers = new Map<string, AbortController>();

/**
 * 初始化落音源 HTTP 代理 IPC
 */
const initLxMusicIpc = (): void => {
  ipcMain.handle(
    LX_HTTP_CHANNEL,
    async (_event, request: LxHttpRequest): Promise<LxHttpResponse> => {
      const { url, options, requestId } = request;
      const controller = new AbortController();
      abortControllers.set(requestId, controller);

      let timeoutId: ReturnType<typeof setTimeout> | null = null;

      try {
        processLog.debug(`[LxMusicHttp] 请求: ${options.method || "GET"} ${url}`);

        const fetchOptions: RequestInit = {
          method: options.method || "GET",
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            ...(options.headers || {}),
          },
          signal: controller.signal,
        };

        // 请求体：raw body > form 表单 > multipart 表单
        if (options.body) {
          fetchOptions.body = options.body;
        } else if (options.form) {
          const formBody = new URLSearchParams(options.form);
          fetchOptions.body = formBody.toString();
          fetchOptions.headers = {
            ...fetchOptions.headers,
            "Content-Type": "application/x-www-form-urlencoded",
          };
        } else if (options.formData) {
          // 使用 Node 全局 FormData，undici fetch 自动处理 multipart 边界
          const formData = new FormData();
          for (const [key, value] of Object.entries(options.formData)) {
            formData.append(key, value);
          }
          fetchOptions.body = formData;
        }

        const timeout = options.timeout || 30000;
        timeoutId = setTimeout(() => {
          processLog.warn(`[LxMusicHttp] 请求超时: ${url}`);
          controller.abort();
        }, timeout);

        const response = await fetch(url, fetchOptions);

        processLog.debug(`[LxMusicHttp] 响应: ${response.status} ${url}`);

        const rawBody = await response.text();

        // JSON 可解析则返回对象，否则保留原始文本
        let parsedBody: unknown = rawBody;
        const contentType = response.headers.get("content-type") || "";
        if (
          contentType.includes("application/json") ||
          rawBody.startsWith("{") ||
          rawBody.startsWith("[")
        ) {
          try {
            parsedBody = JSON.parse(rawBody);
          } catch {
            // 解析失败使用原始字符串
          }
        }

        const headers: Record<string, string | string[]> = {};
        response.headers.forEach((value, key) => {
          headers[key] = value;
        });

        return { statusCode: response.status, headers, body: parsedBody };
      } catch (error: any) {
        processLog.error(`[LxMusicHttp] 请求失败: ${url}`, error?.message);
        throw error;
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
        abortControllers.delete(requestId);
      }
    },
  );

  // 取消进行中的请求
  ipcMain.handle(LX_HTTP_CANCEL_CHANNEL, (_event, requestId: string) => {
    const controller = abortControllers.get(requestId);
    if (controller) {
      processLog.debug(`[LxMusicHttp] 取消请求: ${requestId}`);
      controller.abort();
      abortControllers.delete(requestId);
    }
  });

  processLog.info("[LxMusicHttp] HTTP 代理已初始化");
};

/** 清理所有进行中的请求（应用退出时） */
export const cleanupLxMusicHttp = () => {
  for (const [requestId, controller] of abortControllers.entries()) {
    processLog.debug(`[LxMusicHttp] 清理请求: ${requestId}`);
    controller.abort();
  }
  abortControllers.clear();
};

export default initLxMusicIpc;
