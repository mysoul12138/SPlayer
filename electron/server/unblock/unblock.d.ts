export type SongUrlResult = {
  code: number;
  url: string | null;
  /** 比特率（统一引擎返回） */
  br?: number;
  /** 音频 md5（统一引擎返回） */
  md5?: string;
};

/** 用于校验搜索结果的原曲信息 */
export type SongMatchInfo = {
  keyword: string;
  songName: string;
  artist: string;
};

/** 统一引擎所需的歌曲信息（字段命名对齐 @unblockneteasemusic/server） */
export type SongEngineData = {
  id: number | string;
  name: string;
  artists: { id?: number; name?: string }[] | string;
  album?: { id?: number; name?: string } | string;
  /** 时长，单位毫秒 */
  duration?: number;
};
