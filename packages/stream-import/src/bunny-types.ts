/** Bunny Stream shapes, as its OpenAPI spec (`specs/stream.json`) declares them. */

export interface BunnyVideo {
  videoLibraryId: number;
  guid: string;
  title: string;
  description?: string | null;
  dateUploaded: string;
  views: number;
  isPublic: boolean;
  length: number;
  status: VideoStatus;
  framerate: number;
  rotation?: number | null;
  width: number;
  height: number;
  availableResolutions?: string | null;
  outputCodecs: string;
  thumbnailCount: number;
  encodeProgress: number;
  storageSize: number;
  captions?: Caption[] | null;
  hasMP4Fallback: boolean;
  collectionId?: string | null;
  thumbnailFileName?: string | null;
  thumbnailUrl?: string | null;
  thumbnailBlurhash?: string | null;
  averageWatchTime: number;
  totalWatchTime: number;
  category?: string | null;
  chapters?: Chapter[] | null;
  moments?: Moment[] | null;
  metaTags?: BunnyMetaTag[] | null;
  transcodingMessages?: TranscodingMessage[] | null;
  jitEncodingEnabled?: boolean | null;
  smartGenerateStatus?: SmartGenerateStatus | null;
  smartGenerateFeaturesStatus?: SmartGenerateFeaturesStatus | null;
  hasOriginal?: boolean | null;
  originalHash?: string | null;
  hasHighQualityPreview?: boolean | null;
}

export interface BunnyCollection {
  videoLibraryId?: number;
  guid?: string | null;
  name?: string | null;
  videoCount?: number;
  liveStreamCount?: number;
  totalSize?: number;
  previewVideoIds?: string | null;
  previewImageUrls?: string[] | null;
}

export interface BunnyMetaTag {
  property?: string | null;
  value?: string | null;
}

export interface BunnyStatusModel {
  success?: boolean;
  message?: string | null;
  statusCode?: number;
}

interface Caption {
  srclang?: string | null;
  label?: string | null;
  version?: number;
}

interface Chapter {
  title: string;
  start?: number;
  end?: number;
}

interface Moment {
  label: string;
  timestamp?: number;
}

interface TranscodingMessage {
  timeStamp?: string;
  level?: 0 | 1 | 2 | 3;
  issueCode?: number;
  message?: string | null;
  value?: string | null;
}

interface SmartGenerateFeaturesStatus {
  title?: SmartGenerateStatus | null;
  description?: SmartGenerateStatus | null;
  chapters?: SmartGenerateStatus | null;
  moments?: SmartGenerateStatus | null;
}

type VideoStatus = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
type SmartGenerateStatus = 0 | 1 | 2 | 3 | 4;

/** Values 7-8 are only reported on libraries with JIT encoding. */
export enum BunnyVideoStatus {
  Created = 0,
  Uploaded = 1,
  Processing = 2,
  Transcoding = 3,
  Finished = 4,
  Error = 5,
  UploadFailed = 6,
  JitSegmenting = 7,
  JitPlaylistsCreated = 8,
}

export function videoStatusText(status: number | undefined): string {
  switch (status) {
    case BunnyVideoStatus.Created:
      return "Created";
    case BunnyVideoStatus.Uploaded:
      return "Uploaded";
    case BunnyVideoStatus.Processing:
      return "Processing";
    case BunnyVideoStatus.Transcoding:
      return "Transcoding";
    case BunnyVideoStatus.Finished:
      return "Finished";
    case BunnyVideoStatus.Error:
      return "Error";
    case BunnyVideoStatus.UploadFailed:
      return "Upload Failed";
    case BunnyVideoStatus.JitSegmenting:
      return "JIT Segmenting";
    case BunnyVideoStatus.JitPlaylistsCreated:
      return "JIT Ready";
    default:
      return "Unknown";
  }
}
