/**
 * 落雪音源 HTTP 代理 IPC 类型（主进程与渲染进程共用）
 * 落雪脚本的网络请求经渲染进程 IPC 转发到主进程执行，绕过 CORS
 */

/** 渲染进程发来的 HTTP 请求 */
export interface LxHttpRequest {
  /** 请求地址 */
  url: string;
  /** 请求选项 */
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    form?: Record<string, string>;
    formData?: Record<string, string>;
    timeout?: number;
  };
  /** 请求唯一标识（用于取消） */
  requestId: string;
}

/** 主进程返回的 HTTP 响应 */
export interface LxHttpResponse {
  /** 状态码 */
  statusCode: number;
  /** 响应头 */
  headers: Record<string, string | string[]>;
  /** 响应体（JSON 可解析时为对象，否则为文本） */
  body: unknown;
}

/** lx-music-http IPC channel */
export const LX_HTTP_CHANNEL = "lx-music-http";
/** lx-music-http-cancel IPC channel */
export const LX_HTTP_CANCEL_CHANNEL = "lx-music-http-cancel";
