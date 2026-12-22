/**
 * Stream Quality and Recording Type Definitions
 * 
 * Provides type contracts for stream quality selection, adaptive bitrate options,
 * and recording configuration to enable DVR and quality switching features.
 * 
 * @module types/stream-quality
 * @version 2.0.0
 */

import type { StreamSource } from './common.js';
import type { StreamPlatform } from './stream-domain.js';

/**
 * Supported video codecs for stream qualities
 */
export type VideoCodec = 'h264' | 'h265' | 'vp8' | 'vp9' | 'av1' | 'unknown';

/**
 * Supported audio codecs for stream qualities
 */
export type AudioCodec = 'aac' | 'mp3' | 'opus' | 'vorbis' | 'unknown';

/**
 * Supported container formats for recording
 */
export type RecordingFormat = 'mp4' | 'mkv' | 'ts' | 'flv' | 'webm';

/**
 * Stream resolution identifiers
 */
export type Resolution = 
  | '4320p'  // 8K
  | '2160p'  // 4K
  | '1440p'  // 2K/QHD
  | '1080p'  // Full HD
  | '720p'   // HD
  | '480p'   // SD
  | '360p'   // Low
  | '240p'   // Very Low
  | '144p'   // Minimum
  | 'audio_only'
  | 'unknown';

/**
 * Represents a single stream quality option with its technical specifications
 */
export interface StreamQuality {
  /** Unique identifier for this quality level */
  id: string;
  
  /** Source platform this quality belongs to */
  source: StreamSource;
  
  /** Human-readable quality label (e.g., "1080p60", "720p", "Audio Only") */
  label: string;
  
  /** Video resolution */
  resolution: Resolution;
  
  /** Video bitrate in bits per second */
  videoBitrate: number;
  
  /** Audio bitrate in bits per second */
  audioBitrate: number;
  
  /** Combined bitrate (video + audio) in bits per second */
  totalBitrate: number;
  
  /** Video codec used */
  videoCodec: VideoCodec;
  
  /** Audio codec used */
  audioCodec: AudioCodec;
  
  /** Frame rate (frames per second) */
  frameRate?: number;
  
  /** Direct stream URL (may be signed/expire) */
  url: string;
  
  /** Whether this quality is currently available */
  isAvailable: boolean;
  
  /** MIME type of the stream */
  mimeType?: string;
  
  /** HLS/DASH manifest URL if applicable */
  manifestUrl?: string;
  
  /** DRM protection info if applicable */
  drm?: {
    type: 'widevine' | 'playready' | 'fairplay' | 'clearkey';
    licenseUrl?: string;
    certificateUrl?: string;
  };
  
  /** Additional metadata */
  metadata?: Record<string, unknown>;
}

/**
 * Options for automatic quality selection logic
 */
export interface QualitySelectionOptions {
  /** Preferred resolution (will select closest match) */
  preferredResolution?: Resolution;
  
  /** Maximum allowed bitrate in bits per second */
  maxBitrate?: number;
  
  /** Minimum allowed bitrate in bits per second */
  minBitrate?: number;
  
  /** Enable adaptive bitrate streaming */
  adaptive: boolean;
  
  /** Preferred video codec (will prioritize matching codecs) */
  preferredVideoCodec?: VideoCodec;
  
  /** Preferred audio codec */
  preferredAudioCodec?: AudioCodec;
  
  /** Maximum frame rate */
  maxFrameRate?: number;
  
  /** Allow fallback to lower quality if preferred unavailable */
  allowFallback: boolean;
  
  /** Prefer hardware-decodable codecs */
  preferHardwareDecoding: boolean;
  
  /** Custom quality scoring function */
  customScorer?: (quality: StreamQuality) => number;
}

/**
 * Configuration options for stream recording
 */
export interface RecordingOptions {
  /** Output container format */
  format: RecordingFormat;
  
  /** Segment duration in seconds (for segmented formats) */
  segmentDuration: number;
  
  /** Maximum recording duration in seconds (0 = unlimited) */
  maxDuration: number;
  
  /** Output file/directory path */
  outputPath: string;
  
  /** File naming pattern (supports {timestamp}, {title}, {quality}, {platform}) */
  fileNamePattern?: string;
  
  /** Whether to record all available qualities simultaneously */
  recordAllQualities: boolean;
  
  /** Specific quality IDs to record (if not recording all) */
  qualityIds?: string[];
  
  /** Whether to include metadata in recording */
  includeMetadata: boolean;
  
  /** Whether to split recording on stream interruption */
  splitOnInterruption: boolean;
  
  /** Maximum file size per segment in bytes (0 = unlimited) */
  maxSegmentSize: number;
}

/**
 * Configuration for adaptive bitrate selection algorithm
 */
export interface AdaptiveBitrateConfig {
  /** Minimum acceptable bitrate in bits per second */
  minBitrate: number;
  
  /** Maximum acceptable bitrate in bits per second */
  maxBitrate: number;
  
  /** Preferred video codecs in priority order */
  preferredCodecs: VideoCodec[];
  
  /** Fallback video codecs if preferred unavailable */
  fallbackCodecs: VideoCodec[];
  
  /** Preferred audio codecs in priority order */
  preferredAudioCodecs: AudioCodec[];
  
  /** Fallback audio codecs if preferred unavailable */
  fallbackAudioCodecs: AudioCodec[];
  
  /** Target buffer duration in seconds */
  targetBufferDuration: number;
  
  /** Minimum buffer duration before quality upgrade in seconds */
  minBufferForUpgrade: number;
  
  /** Maximum buffer duration before quality downgrade in seconds */
  maxBufferForDowngrade: number;
  
  /** Bandwidth estimation window in seconds */
  bandwidthEstimationWindow: number;
  
  /** Minimum time between quality switches in seconds */
  minSwitchInterval: number;
  
  /** Enable automatic quality switching based on bandwidth */
  autoSwitch: boolean;
  
  /** Prefer lower latency over higher quality */
  preferLowLatency: boolean;
  
  /** Maximum allowed latency in milliseconds */
  maxLatencyMs: number;
  
  /** Custom weight for resolution in quality scoring (0-1) */
  resolutionWeight: number;
  
  /** Custom weight for bitrate in quality scoring (0-1) */
  bitrateWeight: number;
  
  /** Custom weight for codec efficiency in quality scoring (0-1) */
  codecWeight: number;
  
  /** Custom weight for latency in quality scoring (0-1) */
  latencyWeight: number;
  
  /** Custom weight for stability in quality scoring (0-1) */
  stabilityWeight: number;
}

/**
 * Quality scoring components for intelligent stream selection
 */
export interface QualityScore {
  /** Resolution score (0-100) */
  resolution: number;
  
  /** Bitrate score (0-100) */
  bitrate: number;
  
  /** Codec efficiency score (0-100) */
  codec: number;
  
  /** Latency score (0-100, lower latency = higher score) */
  latency: number;
  
  /** Stability score (0-100, based on historical performance) */
  stability: number;
  
  /** Composite weighted score (0-100) */
  composite: number;
  
  /** Individual component weights used for scoring */
  weights: {
    resolution: number;
    bitrate: number;
    codec: number;
    latency: number;
    stability: number;
  };
}

/**
 * Represents a stream variant for adaptive bitrate selection
 */
export interface StreamVariant {
  /** Unique identifier for this variant */
  id: string;
  
  /** Direct stream URL */
  url: string;
  
  /** Quality label (e.g., "1080p60", "720p") */
  quality: string;
  
  /** Video codec */
  codec: VideoCodec;
  
  /** Audio codec */
  audioCodec: AudioCodec;
  
  /** Video bitrate in bits per second */
  bitrate: number;
  
  /** Audio bitrate in bits per second */
  audioBitrate: number;
  
  /** Total bitrate in bits per second */
  totalBitrate: number;
  
  /** Video resolution */
  resolution: Resolution;
  
  /** Frame rate */
  frameRate?: number;
  
  /** Streaming protocol */
  protocol: 'hls' | 'dash' | 'progressive' | 'webrtc' | 'rtmp' | 'srt';
  
  /** MIME type */
  mimeType?: string;
  
  /** Whether this variant is currently available */
  isAvailable: boolean;
  
  /** DRM information if applicable */
  drm?: {
    type: 'widevine' | 'playready' | 'fairplay' | 'clearkey';
    licenseUrl?: string;
    certificateUrl?: string;
  };
  
  /** Segment duration in seconds (for HLS/DASH) */
  segmentDuration?: number;
  
  /** Average segment size in bytes */
  avgSegmentSize?: number;
  
  /** Estimated latency in milliseconds */
  estimatedLatencyMs?: number;
  
  /** Historical stability score (0-1) */
  stabilityScore?: number;
  
  /** Additional metadata */
  metadata?: Record<string, unknown>;
}

/**
 * Result of quality selection algorithm
 */
export interface QualitySelectionResult {
  /** Selected variant */
  variant: StreamVariant | null;
  
  /** Quality score of selected variant */
  score: QualityScore | null;
  
  /** Reason for selection */
  reason: 'exact_match' | 'closest_match' | 'fallback' | 'bandwidth_adaptation' | 'codec_preference' | 'unavailable';
  
  /** All evaluated variants with their scores */
  evaluatedVariants: Array<{
    variant: StreamVariant;
    score: QualityScore;
  }>;
  
  /** Whether adaptive switching is recommended */
  shouldAdapt: boolean;
  
  /** Recommended next variant for preloading */
  nextVariant?: StreamVariant;
}

/**
 * Bandwidth estimation result
 */
export interface BandwidthEstimate {
  /** Estimated bandwidth in bits per second */
  bandwidthBps: number;
  
  /** Confidence level (0-1) */
  confidence: number;
  
  /** Sample count used for estimation */
  sampleCount: number;
  
  /** Time window of samples in milliseconds */
  windowMs: number;
  
  /** Trend direction */
  trend: 'increasing' | 'decreasing' | 'stable';
  
  /** Timestamp of estimation */
  timestamp: number;
}

/**
 * Quality switch event data
 */
export interface QualitySwitchEvent {
  /** Previous variant */
  fromVariant: StreamVariant | null;
  
  /** New variant */
  toVariant: StreamVariant;
  
  /** Reason for switch */
  reason: 'bandwidth_change' | 'buffer_underrun' | 'buffer_overrun' | 'user_request' | 'codec_change' | 'error_recovery';
  
  /** Bandwidth at time of switch */
  bandwidthBps: number;
  
  /** Buffer level at time of switch in seconds */
  bufferLevel: number;
  
  /** Timestamp of switch */
  timestamp: number;
}

/**
 * Type for the quality selection algorithm function
 */
export type QualitySelector = (
  variants: StreamVariant[],
  config: AdaptiveBitrateConfig,
  bandwidthEstimate?: BandwidthEstimate,
  currentVariant?: StreamVariant | null
) => QualitySelectionResult;

/**
 * Default adaptive bitrate configuration
 */
export const DEFAULT_ADAPTIVE_BITRATE_CONFIG: AdaptiveBitrateConfig = {
  minBitrate: 500_000,        // 500 kbps
  maxBitrate: 50_000_000,     // 50 Mbps
  preferredCodecs: ['h265', 'av1', 'vp9', 'h264'],
  fallbackCodecs: ['h264', 'vp8'],
  preferredAudioCodecs: ['opus', 'aac'],
  fallbackAudioCodecs: ['mp3', 'vorbis'],
  targetBufferDuration: 30,
  minBufferForUpgrade: 15,
  maxBufferForDowngrade: 5,
  bandwidthEstimationWindow: 10,
  minSwitchInterval: 5,
  autoSwitch: true,
  preferLowLatency: false,
  maxLatencyMs: 5000,
  resolutionWeight: 0.3,
  bitrateWeight: 0.25,
  codecWeight: 0.2,
  latencyWeight: 0.15,
  stabilityWeight: 0.1,
};

/**
 * Default quality selection options
 */
export const DEFAULT_QUALITY_SELECTION_OPTIONS: QualitySelectionOptions = {
  adaptive: true,
  allowFallback: true,
  preferHardwareDecoding: true,
};

/**
 * Default recording options
 */
export const DEFAULT_RECORDING_OPTIONS: RecordingOptions = {
  format: 'mp4',
  segmentDuration: 10,
  maxDuration: 0,
  outputPath: './recordings',
  recordAllQualities: false,
  includeMetadata: true,
  splitOnInterruption: true,
  maxSegmentSize: 0,
};

/**
 * Selects the best stream variant based on adaptive bitrate configuration
 * 
 * @param variants - Available stream variants
 * @param config - Adaptive bitrate configuration
 * @param bandwidthEstimate - Optional current bandwidth estimate
 * @param currentVariant - Currently playing variant (for switch hysteresis)
 * @returns Quality selection result with chosen variant and scoring details
 */
export function selectBestVariant(
  variants: StreamVariant[],
  config: AdaptiveBitrateConfig,
  bandwidthEstimate?: BandwidthEstimate,
  currentVariant?: StreamVariant | null
): QualitySelectionResult {
  // Filter available variants
  const availableVariants = variants.filter(v => v.isAvailable);
  
  if (availableVariants.length === 0) {
    return {
      variant: null,
      score: null,
      reason: 'unavailable',
      evaluatedVariants: [],
      shouldAdapt: false,
    };
  }
  
  // Filter by bitrate constraints
  const bitrateFiltered = availableVariants.filter(v => 
    v.totalBitrate >= config.minBitrate && v.totalBitrate <= config.maxBitrate
  );
  
  const candidates = bitrateFiltered.length > 0 ? bitrateFiltered : availableVariants;
  
  // Score each variant
  const scoredVariants = candidates.map(variant => ({
    variant,
    score: calculateQualityScore(variant, config, bandwidthEstimate),
  }));
  
  // Sort by composite score descending
  scoredVariants.sort((a, b) => b.score.composite - a.score.composite);
  
  // Apply hysteresis: prefer current variant if score is close
  let selected = scoredVariants[0];
  if (currentVariant && config.autoSwitch) {
    const currentScored = scoredVariants.find(s => s.variant.id === currentVariant.id);
    if (currentScored && 
        (selected.score.composite - currentScored.score.composite) < 5 &&
        currentScored.score.composite > 70) {
      selected = currentScored;
    }
  }
  
  // Determine switch reason
  let reason: QualitySelectionResult['reason'] = 'exact_match';
  if (!currentVariant) {
    reason = 'exact_match';
  } else if (selected.variant.id !== currentVariant.id) {
    if (bandwidthEstimate && bandwidthEstimate.bandwidthBps < currentVariant.totalBitrate) {
      reason = 'bandwidth_adaptation';
    } else if (config.preferredCodecs.includes(selected.variant.codec) && 
               !config.preferredCodecs.includes(currentVariant.codec)) {
      reason = 'codec_preference';
    } else {
      reason = 'fallback';
    }
  }
  
  // Determine next variant for preloading (next lower quality)
  const currentIndex = scoredVariants.findIndex(s => s.variant.id === selected.variant.id);
  const nextVariant = currentIndex < scoredVariants.length - 1 
    ? scoredVariants[currentIndex + 1].variant 
    : undefined;
  
  return {
    variant: selected.variant,
    score: selected.score,
    reason,
    evaluatedVariants: scoredVariants,
    shouldAdapt: config.autoSwitch && selected.variant.id !== currentVariant?.id,
    nextVariant,
  };
}

/**
 * Calculates quality score for a stream variant
 * 
 * @param variant - Stream variant to score
 * @param config - Adaptive bitrate configuration with weights
 * @param bandwidthEstimate - Optional bandwidth estimate for latency scoring
 * @returns Quality score with component breakdown
 */
export function calculateQualityScore(
  variant: StreamVariant,
  config: AdaptiveBitrateConfig,