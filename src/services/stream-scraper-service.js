const axios = require('axios');
const cheerio = require('cheerio');
const { StructuredLogger } = require('./structured-logging-service');
const { TelemetryService } = require('./telemetry-service');
const { ConfigService } = require('./config-service');
const { RetryPolicy, defaultRetryPolicy } = require('../utils/retry-policy');

class CircuitBreaker {
  constructor(options = {}) {
    this.failureThreshold = options.failureThreshold || 5;
    this.resetTimeout = options.resetTimeout || 30000;
    this.successThreshold = options.successThreshold || 2;
    this.failureCount = 0;
    this.successCount = 0;
    this.lastFailureTime = null;
    this.state = 'CLOSED';
    this.totalRequests = 0;
    this.rejectedRequests = 0;
  }

  async execute(operation) {
    this.totalRequests++;

    if (this.state === 'OPEN') {
      if (Date.now() - this.lastFailureTime >= this.resetTimeout) {
        this.state = 'HALF_OPEN';
        this.successCount = 0;
      } else {
        this.rejectedRequests++;
        throw new Error('Circuit breaker is OPEN');
      }
    }

    try {
      const result = await operation();
      this.onSuccess();
      return result;
    } catch (error) {
      this.onFailure();
      throw error;
    }
  }

  onSuccess() {
    if (this.state === 'HALF_OPEN') {
      this.successCount++;
      if (this.successCount >= this.successThreshold) {
        this.state = 'CLOSED';
        this.failureCount = 0;
        this.successCount = 0;
      }
    } else if (this.state === 'CLOSED') {
      this.failureCount = 0;
    }
  }

  onFailure() {
    this.failureCount++;
    this.lastFailureTime = Date.now();
    
    if (this.state === 'HALF_OPEN') {
      this.state = 'OPEN';
      this.successCount = 0;
    } else if (this.state === 'CLOSED' && this.failureCount >= this.failureThreshold) {
      this.state = 'OPEN';
    }
  }

  getState() {
    return this.state;
  }

  getMetrics() {
    return {
      state: this.state,
      failureCount: this.failureCount,
      successCount: this.successCount,
      lastFailureTime: this.lastFailureTime,
      totalRequests: this.totalRequests,
      rejectedRequests: this.rejectedRequests
    };
  }

  reset() {
    this.failureCount = 0;
    this.successCount = 0;
    this.lastFailureTime = null;
    this.state = 'CLOSED';
    this.totalRequests = 0;
    this.rejectedRequests = 0;
  }
}

class StreamScraperError extends Error {
  constructor(message, code, details = {}) {
    super(message);
    this.name = 'StreamScraperError';
    this.code = code;
    this.details = details;
  }
}

const ERROR_CODES = {
  NETWORK_ERROR: 'NETWORK_ERROR',
  TIMEOUT_ERROR: 'TIMEOUT_ERROR',
  HTTP_ERROR: 'HTTP_ERROR',
  PARSING_ERROR: 'PARSING_ERROR',
  CIRCUIT_OPEN: 'CIRCUIT_OPEN',
  MAX_RETRIES_EXCEEDED: 'MAX_RETRIES_EXCEEDED',
  INVALID_RESPONSE: 'INVALID_RESPONSE'
};

class StreamVariant {
  constructor(data = {}) {
    this.url = data.url || '';
    this.bandwidth = data.bandwidth || 0;
    this.width = data.width || 0;
    this.height = data.height || 0;
    this.codecs = data.codecs || '';
    this.frameRate = data.frameRate || 0;
    this.audioChannels = data.audioChannels || 0;
    this.audioSampleRate = data.audioSampleRate || 0;
    this.language = data.language || '';
    this.isAudioOnly = data.isAudioOnly || false;
    this.isVideoOnly = data.isVideoOnly || false;
    this.mimeType = data.mimeType || '';
    this.segmentDuration = data.segmentDuration || 0;
    this.averageBitrate = data.averageBitrate || 0;
    this.peakBitrate = data.peakBitrate || 0;
    this.resolution = this.width && this.height ? `${this.width}x${this.height}` : '';
    this.qualityLabel = data.qualityLabel || '';
  }

  getQualityScore(config = {}) {
    const weights = config.qualityWeights || {
      resolution: 0.4,
      bitrate: 0.3,
      frameRate: 0.15,
      audioQuality: 0.1,
      codecEfficiency: 0.05
    };

    const maxResolution = config.maxResolution || { width: 3840, height: 2160 };
    const maxBitrate = config.maxBitrate || 25000000;
    const maxFrameRate = config.maxFrameRate || 60;
    const maxAudioBitrate = config.maxAudioBitrate || 384000;

    const resolutionScore = this.width && this.height 
      ? Math.min(1, (this.width * this.height) / (maxResolution.width * maxResolution.height))
      : 0;

    const bitrateScore = this.bandwidth 
      ? Math.min(1, this.bandwidth / maxBitrate)
      : 0;

    const frameRateScore = this.frameRate 
      ? Math.min(1, this.frameRate / maxFrameRate)
      : 0;

    const audioBitrate = this.audioSampleRate * this.audioChannels * 16;
    const audioQualityScore = audioBitrate 
      ? Math.min(1, audioBitrate / maxAudioBitrate)
      : 0;

    const codecEfficiencyScore = this.getCodecEfficiencyScore();

    return (
      resolutionScore * weights.resolution +
      bitrateScore * weights.bitrate +
      frameRateScore * weights.frameRate +
      audioQualityScore * weights.audioQuality +
      codecEfficiencyScore * weights.codecEfficiency
    );
  }

  getCodecEfficiencyScore() {
    const codec = this.codecs.toLowerCase();
    if (codec.includes('av01') || codec.includes('av1')) return 1.0;
    if (codec.includes('hev1') || codec.includes('hvc1') || codec.includes('hevc')) return 0.9;
    if (codec.includes('vp9')) return 0.85;
    if (codec.includes('avc1') || codec.includes('h264')) return 0.7;
    if (codec.includes('vp8')) return 0.6;
    return 0.5;
  }

  matchesPreferences(preferences = {}) {
    if (preferences.maxResolution) {
      const [maxW, maxH] = preferences.maxResolution.split('x').map(Number);
      if (this.width > maxW || this.height > maxH) return false;
    }
    if (preferences.minResolution) {
      const [minW, minH] = preferences.minResolution.split('x').map(Number);
      if (this.width < minW || this.height < minH) return false;
    }
    if (preferences.maxBitrate && this.bandwidth > preferences.maxBitrate) return false;
    if (preferences.minBitrate && this.bandwidth < preferences.minBitrate) return false;
    if (preferences.preferredCodecs && preferences.preferredCodecs.length > 0) {
      const hasPreferredCodec = preferences.preferredCodecs.some(c => 
        this.codecs.toLowerCase().includes(c.toLowerCase())
      );
      if (!hasPreferredCodec) return false;
    }
    if (preferences.excludedCodecs && preferences.excludedCodecs.length > 0) {
      const hasExcludedCodec = preferences.excludedCodecs.some(c => 
        this.codecs.toLowerCase().includes(c.toLowerCase())
      );
      if (hasExcludedCodec) return false;
    }
    if (preferences.audioOnly && !this.isAudioOnly) return false;
    if (preferences.videoOnly && !this.isVideoOnly) return false;
    if (preferences.language && this.language !== preferences.language) return false;
    return true;
  }

  toJSON() {
    return {
      url: this.url,
      bandwidth: this.bandwidth,
      width: this.width,
      height: this.height,
      codecs: this.codecs,
      frameRate: this.frameRate,
      audioChannels: this.audioChannels,
      audioSampleRate: this.audioSampleRate,
      language: this.language,
      isAudioOnly: this.isAudioOnly,
      isVideoOnly: this.isVideoOnly,
      mimeType: this.mimeType,
      segmentDuration: this.segmentDuration,
      averageBitrate: this.averageBitrate,
      peakBitrate: this.peakBitrate,
      resolution: this.resolution,
      qualityLabel: this.qualityLabel
    };
  }
}

class StreamScraperService {
  constructor(options = {}) {
    this.config = options.config || new ConfigService();
    this.logger = options.logger || new StructuredLogger();
    this.telemetry = options.telemetry || new TelemetryService();
    
    this.maxRetries = options.maxRetries || 3;
    this.baseDelay = options.baseDelay || 1000;
    this.connectTimeout = options.connectTimeout || 5000;
    this.responseTimeout = options.responseTimeout || 15000;
    
    this.circuitBreaker = new CircuitBreaker({
      failureThreshold: options.circuitBreakerThreshold || 5,
      resetTimeout: options.circuitBreakerResetTimeout || 30000,
      successThreshold: options.circuitBreakerSuccessThreshold || 2
    });

    this.retryPolicy = options.retryPolicy || defaultRetryPolicy;

    this.userAgents = this.config.get('scraper.userAgents') || [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    ];

    this.qualityConfig = this.config.get('stream.quality') || {
      preferredCodecs: ['av01', 'hev1', 'hvc1', 'vp9', 'avc1'],
      excludedCodecs: [],
      maxResolution: '3840x2160',
      minResolution: '640x360',
      maxBitrate: 25000000,
      minBitrate: 500000,
      qualityWeights: {
        resolution: 0.4,
        bitrate: 0.3,
        frameRate: 0.15,
        audioQuality: 0.1,
        codecEfficiency: 0.05
      }
    };

    this.axiosInstance = axios.create({
      timeout: this.connectTimeout + this.responseTimeout,
      maxRedirects: 5,
      validateStatus: (status) => status >= 200 && status < 400
    });
  }

  getRandomUserAgent() {
    return this.userAgents[Math.floor(Math.random() * this.userAgents.length)];
  }

  async fetchManifest(url, options = {}) {
    const startTime = Date.now();
    const headers = {
      'User-Agent': this.getRandomUserAgent(),
      'Accept': '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Cache-Control': 'no-cache',
      ...options.headers
    };

    const fetchOperation = async () => {
      const response = await this.axiosInstance.get(url, {
        headers,
        timeout: this.connectTimeout + this.responseTimeout,
        responseType: 'text',
        maxContentLength: 50 * 1024 * 1024
      });
      return response.data;
    };

    try {
      const manifestText = await this.circuitBreaker.execute(fetchOperation);
      const duration = Date.now() - startTime;
      
      this.telemetry.recordMetric('stream.manifest.fetch.duration', duration, {
        url: this.sanitizeUrl(url),
        size: manifestText.length
      });
      
      this.logger.info('Manifest fetched successfully', {
        url: this.sanitizeUrl(url),
        duration,
        size: manifestText.length
      });
      
      return manifestText;
    } catch (error) {
      const duration = Date.now() - startTime;
      this.telemetry.recordMetric('stream.manifest.fetch.error', 1, {
        url: this.sanitizeUrl(url),
        error: error.code || error.message
      });
      
      if (error.message === 'Circuit breaker is OPEN') {
        throw new StreamScraperError('Circuit breaker is open', ERROR_CODES.CIRCUIT_OPEN, { url });
      }
      
      if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
        throw new StreamScraperError('Manifest fetch timeout', ERROR_CODES.TIMEOUT_ERROR, { url, originalError: error.message });
      }
      
      if (error.response) {
        throw new StreamScraperError(`HTTP ${error.response.status}`, ERROR_CODES.HTTP_ERROR, { 
          url, 
          status: error.response.status 
        });
      }
      
      throw new StreamScraperError('Network error fetching manifest', ERROR_CODES.NETWORK_ERROR, { url, originalError: error.message });
    }
  }

  sanitizeUrl(url) {
    try {
      const u = new URL(url);
      u.search = '';
      u.hash = '';
      return u.toString();
    } catch {
      return url;
    }
  }

  parseHLSManifest(manifestText, baseUrl = '') {
    const variants = [];
    const lines = manifestText.split('\n').map(line => line.trim()).filter(line => line.length > 0);
    
    let currentVariant = null;
    let masterPlaylist = false;
    let mediaSequence = 0;
    let targetDuration = 0;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      
      if (line.startsWith('#EXTM3U')) {
        continue;
      }
      
      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        masterPlaylist = true;
        const attrs = this.parseHLSAttributes(line.substring('#EXT-X-STREAM-INF:'.length));
        currentVariant = {
          bandwidth: parseInt(attrs.BANDWIDTH, 10) || 0,
          width: parseInt(attrs.RESOLUTION?.split('x')[0], 10) || 0,
          height: parseInt(attrs.RESOLUTION?.split('x')[1], 10) || 0,
          codecs: attrs.CODECS || '',
          frameRate: parseFloat(attrs['FRAME-RATE']) || 0,
          audioChannels: parseInt(attrs.AUDIO?.split('-')[1], 10) || 0,
          averageBitrate: parseInt(attrs['AVERAGE-BANDWIDTH'], 10) || 0,
          qualityLabel: attrs.NAME || ''
        };
        continue;
      }
      
      if (line.startsWith('#EXT-X-MEDIA:')) {
        const attrs = this.parseHLSAttributes(line.substring('#EXT-X-MEDIA:'.length));
        if (attrs.TYPE === 'AUDIO') {
          const audioVariant = new StreamVariant({
            url: this.resolveUrl(attrs.URI, baseUrl),
            bandwidth: parseInt(attrs.BANDWIDTH, 10) || 128000,
            codecs: attrs.CODECS || '',
            language: attrs.LANGUAGE || '',
            isAudioOnly: true,
            qualityLabel: attrs.NAME || 'audio'
          });
          variants.push(audioVariant);
        }
        continue;
      }
      
      if (line.startsWith('#EXT-X-TARGETDURATION:')) {
        targetDuration = parseInt(line.split(':')[1], 10) || 0;
        continue;
      }
      
      if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
        mediaSequence = parseInt(line.split(':')[1], 10) || 0;
        continue;
      }
      
      if (line.startsWith('#EXTINF:')) {
        if (!masterPlaylist) {
          const durationMatch = line.match(/#EXTINF:([\d.]+)/);
          const segmentDuration = durationMatch ? parseFloat(durationMatch[1]) : 0;
        }
        continue;
      }
      
      if (!line.startsWith('#') && currentVariant) {
        currentVariant.url = this.resolveUrl(line, baseUrl);
        currentVariant.segmentDuration = targetDuration;