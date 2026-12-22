const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const ffmpegStatic = require('ffmpeg-static');
const StructuredLoggingService = require('./structured-logging-service');

class SegmentManager extends EventEmitter {
  constructor(options = {}) {
    super();
    this.logger = options.logger;
    this.enableAdaptiveSegmentation = options.enableAdaptiveSegmentation !== false;
    this.segments = new Map(); // streamId -> Array of segment objects
    this.currentSegments = new Map(); // streamId -> current segment info
    this.segmentCounter = new Map(); // streamId -> counter
  }

  startSegment(streamId, quality) {
    if (!this.enableAdaptiveSegmentation) {
      return null;
    }

    const counter = (this.segmentCounter.get(streamId) || 0) + 1;
    this.segmentCounter.set(streamId, counter);

    const segment = {
      id: `${streamId}_seg_${counter}`,
      streamId,
      quality,
      startTime: Date.now(),
      endTime: null,
      filepath: null,
      duration: 0,
      status: 'recording'
    };

    if (!this.segments.has(streamId)) {
      this.segments.set(streamId, []);
    }
    this.segments.get(streamId).push(segment);
    this.currentSegments.set(streamId, segment);

    this.logger.debug('Segment started', { streamId, segmentId: segment.id, quality });
    return segment;
  }

  onQualityChange(streamId, newQuality) {
    if (!this.enableAdaptiveSegmentation) {
      return null;
    }

    const currentSegment = this.currentSegments.get(streamId);
    if (currentSegment && currentSegment.quality !== newQuality) {
      this._finalizeCurrentSegment(streamId);
      return this.startSegment(streamId, newQuality);
    }
    return currentSegment;
  }

  _finalizeCurrentSegment(streamId) {
    const currentSegment = this.currentSegments.get(streamId);
    if (currentSegment && currentSegment.status === 'recording') {
      currentSegment.endTime = Date.now();
      currentSegment.duration = currentSegment.endTime - currentSegment.startTime;
      currentSegment.status = 'completed';
      
      this.logger.debug('Segment finalized', { 
        streamId, 
        segmentId: currentSegment.id, 
        quality: currentSegment.quality,
        duration: currentSegment.duration 
      });
      
      this.emit('segmentCreated', {
        streamId,
        segment: { ...currentSegment }
      });
    }
    this.currentSegments.delete(streamId);
  }

  setSegmentFilepath(streamId, filepath) {
    const currentSegment = this.currentSegments.get(streamId);
    if (currentSegment) {
      currentSegment.filepath = filepath;
    }
  }

  getSegments(streamId) {
    return this.segments.get(streamId) || [];
  }

  getCompletedSegments(streamId) {
    const segments = this.segments.get(streamId) || [];
    return segments.filter(s => s.status === 'completed' && s.filepath);
  }

  async finalizeRecording(streamId, outputPath, options = {}) {
    const segments = this.getCompletedSegments(streamId);
    
    if (segments.length === 0) {
      this.logger.warn('No completed segments to merge', { streamId });
      return { success: false, error: 'No segments to merge' };
    }

    if (segments.length === 1) {
      // Single segment, just copy/move
      try {
        fs.copyFileSync(segments[0].filepath, outputPath);
        this.logger.info('Single segment copied as final recording', { 
          streamId, 
          outputPath,
          segmentId: segments[0].id 
        });
        return { success: true, outputPath, segmentCount: 1 };
      } catch (err) {
        this.logger.error('Failed to copy single segment', { streamId, error: err.message });
        return { success: false, error: err.message };
      }
    }

    // Multiple segments - use ffmpeg concat demuxer
    const concatFile = `${outputPath}.concat.txt`;
    const validSegments = segments.filter(s => fs.existsSync(s.filepath));
    
    if (validSegments.length === 0) {
      return { success: false, error: 'No valid segment files found' };
    }

    try {
      // Create concat file
      const concatContent = validSegments
        .map(s => `file '${path.resolve(s.filepath).replace(/'/g, "'\\''")}'`)
        .join('\n');
      fs.writeFileSync(concatFile, concatContent);

      // Run ffmpeg concat
      const result = await this._runFFmpegConcat(concatFile, outputPath, options);
      
      // Cleanup concat file
      try { fs.unlinkSync(concatFile); } catch (_) {}

      if (result.success) {
        this.logger.info('Recording finalized with segment merging', {
          streamId,
          outputPath,
          segmentCount: validSegments.length,
          totalDuration: validSegments.reduce((sum, s) => sum + s.duration, 0)
        });
        
        this.emit('recordingFinalized', {
          streamId,
          outputPath,
          segmentCount: validSegments.length,
          segments: validSegments.map(s => ({ id: s.id, quality: s.quality, duration: s.duration }))
        });
      }

      return result;
    } catch (err) {
      this.logger.error('Failed to finalize recording', { streamId, error: err.message });
      try { fs.unlinkSync(concatFile); } catch (_) {}
      return { success: false, error: err.message };
    }
  }

  _runFFmpegConcat(concatFile, outputPath, options) {
    return new Promise((resolve) => {
      const args = [
        '-f', 'concat',
        '-safe', '0',
        '-i', concatFile,
        '-c', options.videoCodec || 'copy',
        '-c:a', options.audioCodec || 'copy',
        '-y',
        outputPath
      ];

      const ffmpegPath = ffmpegStatic || 'ffmpeg';
      const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      
      let stderr = '';
      proc.stderr.on('data', (data) => { stderr += data.toString(); });
      
      proc.on('close', (code) => {
        if (code === 0) {
          resolve({ success: true, outputPath });
        } else {
          resolve({ success: false, error: `FFmpeg exited with code ${code}: ${stderr}` });
        }
      });
      
      proc.on('error', (err) => {
        resolve({ success: false, error: err.message });
      });
    });
  }

  cleanup(streamId) {
    const segments = this.segments.get(streamId) || [];
    for (const segment of segments) {
      if (segment.filepath && fs.existsSync(segment.filepath)) {
        try { fs.unlinkSync(segment.filepath); } catch (_) {}
      }
    }
    this.segments.delete(streamId);
    this.currentSegments.delete(streamId);
    this.segmentCounter.delete(streamId);
  }
}

class StreamRecordingService extends EventEmitter {
  constructor(options = {}) {
    super();
    
    this.logger = options.logger || new StructuredLoggingService();
    this.maxConcurrentRecordings = options.maxConcurrentRecordings || 5;
    this.defaultMaxDuration = options.defaultMaxDuration || 3600000; // 1 hour default
    this.storagePath = options.storagePath || path.join(process.cwd(), 'recordings');
    this.cleanupInterval = options.cleanupInterval || 300000; // 5 minutes
    this.enableAdaptiveSegmentation = options.enableAdaptiveSegmentation !== false;
    
    this.recordings = new Map();
    this.cleanupTimer = null;
    this.segmentManager = new SegmentManager({
      logger: this.logger,
      enableAdaptiveSegmentation: this.enableAdaptiveSegmentation
    });
    
    // Forward segment events
    this.segmentManager.on('segmentCreated', (data) => this.emit('segmentCreated', data));
    this.segmentManager.on('recordingFinalized', (data) => this.emit('recordingFinalized', data));
    
    this._ensureStorageDirectory();
    this._startCleanupJob();
  }

  _ensureStorageDirectory() {
    if (!fs.existsSync(this.storagePath)) {
      fs.mkdirSync(this.storagePath, { recursive: true });
    }
  }

  _startCleanupJob() {
    this.cleanupTimer = setInterval(() => {
      this._cleanupExpiredRecordings();
    }, this.cleanupInterval);
    
    this.cleanupTimer.unref();
  }

  _cleanupExpiredRecordings() {
    const now = Date.now();
    
    for (const [recordingId, recording] of this.recordings.entries()) {
      if (recording.status === 'completed' || recording.status === 'failed') {
        const age = now - recording.endedAt;
        const maxAge = recording.options.retentionPeriod || 86400000; // 24 hours default
        
        if (age > maxAge) {
          this._deleteRecordingFiles(recordingId);
          this.recordings.delete(recordingId);
          this.logger.info('Recording cleaned up', { recordingId, age });
        }
      } else if (recording.status === 'recording') {
        const duration = now - recording.startedAt;
        const maxDuration = recording.options.maxDuration || this.defaultMaxDuration;
        
        if (duration > maxDuration) {
          this.logger.warn('Recording exceeded max duration, stopping', { 
            recordingId, 
            duration, 
            maxDuration 
          });
          this.stopRecording(recordingId).catch(err => {
            this.logger.error('Failed to stop expired recording', { recordingId, error: err.message });
          });
        }
      }
    }
  }

  _getActiveRecordingCount() {
    let count = 0;
    for (const recording of this.recordings.values()) {
      if (recording.status === 'recording') {
        count++;
      }
    }
    return count;
  }

  async startRecording(streamUrl, options = {}) {
    const activeCount = this._getActiveRecordingCount();
    if (activeCount >= this.maxConcurrentRecordings) {
      throw new Error(`Maximum concurrent recordings (${this.maxConcurrentRecordings}) reached`);
    }

    const recordingId = `rec_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const recordingDir = path.join(this.storagePath, recordingId);
    
    fs.mkdirSync(recordingDir, { recursive: true });

    const recordingOptions = {
      maxDuration: options.maxDuration || this.defaultMaxDuration,
      segmentDuration: options.segmentDuration || 10,
      retentionPeriod: options.retentionPeriod || 86400000,
      format: options.format || 'hls',
      videoCodec: options.videoCodec || 'copy',
      audioCodec: options.audioCodec || 'copy',
      enableAdaptiveSegmentation: options.enableAdaptiveSegmentation !== false,
      ...options
    };

    const recording = {
      id: recordingId,
      streamUrl,
      options: recordingOptions,
      status: 'starting',
      startedAt: Date.now(),
      endedAt: null,
      directory: recordingDir,
      manifestPath: path.join(recordingDir, 'playlist.m3u8'),
      segmentPattern: path.join(recordingDir, 'segment_%05d.ts'),
      ffmpegProcess: null,
      segmentCount: 0,
      totalDuration: 0,
      error: null,
      currentQuality: null,
      adaptiveSegmentation: recordingOptions.enableAdaptiveSegmentation
    };

    this.recordings.set(recordingId, recording);

    try {
      await this._startFFmpegRecording(recording);
      recording.status = 'recording';
      this.logger.info('Recording started', { recordingId, streamUrl });
      return recordingId;
    } catch (err) {
      recording.status = 'failed';
      recording.error = err.message;
      recording.endedAt = Date.now();
      this.logger.error('Failed to start recording', { recordingId, error: err.message });
      throw err;
    }
  }

  async _startFFmpegRecording(recording) {
    return new Promise((resolve, reject) => {
      const args = [
        '-i', recording.streamUrl,
        '-c:v', recording.options.videoCodec,
        '-c:a', recording.options.audioCodec,
        '-f', 'hls',
        '-hls_time', recording.options.segmentDuration.toString(),
        '-hls_list_size', '0',
        '-hls_segment_filename', recording.segmentPattern,
        '-y',
        recording.manifestPath
      ];

      const ffmpegPath = ffmpegStatic || 'ffmpeg';
      const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      
      recording.ffmpegProcess = proc;
      
      let stderr = '';
      proc.stderr.on('data', (data) => { 
        stderr += data.toString();
        this._parseFFmpegProgress(recording, data.toString());
      });
      
      proc.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`FFmpeg exited with code ${code}: ${stderr}`));
        }
      });
      
      proc.on('error', (err) => {
        reject(err);
      });
      
      // Give it a moment to start
      setTimeout(() => resolve(), 1000);
    });
  }

  _parseFFmpegProgress(recording, output) {
    // Parse segment creation from ffmpeg output
    const segmentMatch = output.match(/segment[_\s]?(\d+)\.ts/);
    if (segmentMatch) {
      recording.segmentCount = parseInt(segmentMatch[1], 10);
    }
  }

  async stopRecording(recordingId) {
    const recording = this.recordings.get(recordingId);
    if (!recording) {
      throw new Error(`Recording not found: ${recordingId}`);
    }

    if (recording.status !== 'recording' && recording.status !== 'starting') {
      throw new Error(`Recording not in progress: ${recordingId}`);
    }

    return new Promise((resolve, reject) => {
      if (recording.ffmpegProcess) {
        recording.ffmpegProcess.on('close', async (code) => {
          try {
            await this._finalizeRecording(recording);
            resolve(recording);
          } catch (err) {
            reject(err);
          }
        });
        
        recording.ffmpegProcess.kill('SIGTERM');
        
        // Force kill after 10 seconds
        setTimeout(() => {
          if (recording.ffmpegProcess && !recording.ffmpegProcess.killed) {
            recording.ffmpegProcess.kill('SIGKILL');
          }
        }, 10000);
      } else {
        this._finalizeRecording(recording).then(resolve).catch(reject);
      }
    });
  }

  async _finalizeRecording(recording) {
    recording.status = 'completed';
    recording.endedAt = Date.now();
    recording.totalDuration = recording.endedAt - recording.startedAt;

    // Finalize any active segment
    if (recording.adaptiveSegmentation) {
      this.segmentManager._finalizeCurrentSegment(recording.id);
    }

    // Merge segments if adaptive segmentation enabled
    if (recording.adaptiveSegmentation) {
      const outputPath = path.join(recording.directory, 'recording_merged.ts');
      const result = await this.segmentManager.finalizeRecording(
        recording.id, 
        outputPath,
        {
          videoCodec: recording.options.videoCodec,
          audioCodec: recording.options.audioCodec
        }
      );
      
      if (result.success) {
        recording.mergedOutputPath = result.outputPath;
        recording.segmentCount = result.segmentCount || recording.segmentCount;
      } else {
        this.logger.warn('Segment merging failed, keeping original segments', { 
          recordingId: recording.id, 
          error: result.error 
        });
      }
    }

    this.logger.info('Recording completed', { 
      recordingId: recording.id, 
      duration: recording.totalDuration,
      segmentCount: recording.segmentCount 
    });
    
    return recording;
  }

  async onQualityChange(recordingId, newQuality) {
    const recording = this.recordings.get(recordingId);
    if (!recording || recording.status !== 'recording') {
      return null;
    }

    if (!recording.adaptiveSegmentation) {
      recording.currentQuality = newQuality;
      return recording.currentQuality;
    }

    if (recording.currentQuality !== newQuality) {
      this.logger.info('Quality change detected', { 
        recordingId, 
        oldQuality: recording.currentQuality, 
        newQuality 
      });
      
      // Finalize current segment and start new one
      const newSegment = this.segmentManager.onQualityChange