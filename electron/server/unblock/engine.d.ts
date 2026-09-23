// @unblockneteasemusic/server 包为 CommonJS 且无类型声明，此处补充模块声明
// 实际入口为 src/provider/match.js：match(id, source, data) => Promise<AudioData>
declare module "@unblockneteasemusic/server" {
  interface AudioData {
    url: string;
    br: number;
    size: number;
    md5?: string;
    source?: string;
  }

  /**
   * 统一解锁解析入口
   * @param id 网易云歌曲 id（data 缺字段时用于回源查询）
   * @param source 平台列表，如 ["kugou"]
   * @param data 歌曲信息 { id, name, artists, album, duration(ms) }
   */
  function match(
    id: number | string,
    source: string[],
    data?: Record<string, unknown>,
  ): Promise<AudioData>;

  export default match;
}
