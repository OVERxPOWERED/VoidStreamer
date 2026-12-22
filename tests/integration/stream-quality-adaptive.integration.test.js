const nock = require('nock');
const { parseHLSManifest, parseDASHManifest, scoreVariants, selectOptimalStream } = require('../../src/stream/manifest-parser');
const { RecordingService } = require('../../src/recording/recording-service');
const { SegmentMerger } = require('../../src/recording/segment-merger');

describe('Adaptive Quality Selection Integration Tests', () => {
  let clock;
  const baseUrl = 'https://cdn.example.com';

  beforeEach(() => {
    clock = jest.useFakeTimers();
    nock.cleanAll();
  });

  afterEach(() => {
    clock.useRealTimers();
    nock.cleanAll();
  });

  describe('parseHLSManifest', () => {
    const hlsManifest = `#EXTM3U
#EXT-X-VERSION:6
#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2",FRAME-RATE=30.0
https://cdn.example.com/720p/playlist.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,CODECS="avc1.4d401f,mp4a.40.2",FRAME-RATE=60.0
https://cdn.example.com/1080p/playlist.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=3840x2160,CODECS="hev1.1.6.L153.B0,mp4a.40.2",FRAME-RATE=30.0
https://cdn.example.com/4k/playlist.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=854x480,CODECS="avc1.4d401f,mp4a.40.2",FRAME-RATE=30.0
https://cdn.example.com/480p/playlist.m3u8`;

    it('extracts variants with correct bitrate, resolution, codec, and frame rate', async () => {
      nock(baseUrl)
        .get('/master.m3u8')
        .reply(200, hlsManifest);

      const variants = await parseHLSManifest(`${baseUrl}/master.m3u8`);

      expect(variants).toHaveLength(4);
      
      const v720 = variants.find(v => v.resolution === '1280x720');
      expect(v720).toEqual({
        url: 'https://cdn.example.com/720p/playlist.m3u8',
        bitrate: 2500000,
        resolution: '1280x720',
        width: 1280,
        height: 720,
        codecs: ['avc1.4d401f', 'mp4a.40.2'],
        videoCodec: 'avc1.4d401f',
        audioCodec: 'mp4a.40.2',
        frameRate: 30.0,
        manifestType: 'hls'
      });

      const v1080 = variants.find(v => v.resolution === '1920x1080');
      expect(v1080).toEqual({
        url: 'https://cdn.example.com/1080p/playlist.m3u8',
        bitrate: 5000000,
        resolution: '1920x1080',
        width: 1920,
        height: 1080,
        codecs: ['avc1.4d401f', 'mp4a.40.2'],
        videoCodec: 'avc1.4d401f',
        audioCodec: 'mp4a.40.2',
        frameRate: 60.0,
        manifestType: 'hls'
      });

      const v4k = variants.find(v => v.resolution === '3840x2160');
      expect(v4k).toEqual({
        url: 'https://cdn.example.com/4k/playlist.m3u8',
        bitrate: 8000000,
        resolution: '3840x2160',
        width: 3840,
        height: 2160,
        codecs: ['hev1.1.6.L153.B0', 'mp4a.40.2'],
        videoCodec: 'hev1.1.6.L153.B0',
        audioCodec: 'mp4a.40.2',
        frameRate: 30.0,
        manifestType: 'hls'
      });

      const v480 = variants.find(v => v.resolution === '854x480');
      expect(v480).toEqual({
        url: 'https://cdn.example.com/480p/playlist.m3u8',
        bitrate: 1200000,
        resolution: '854x480',
        width: 854,
        height: 480,
        codecs: ['avc1.4d401f', 'mp4a.40.2'],
        videoCodec: 'avc1.4d401f',
        audioCodec: 'mp4a.40.2',
        frameRate: 30.0,
        manifestType: 'hls'
      });
    });

    it('handles missing optional attributes gracefully', async () => {
      const minimalManifest = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=3000000
https://cdn.example.com/stream.m3u8`;

      nock(baseUrl)
        .get('/minimal.m3u8')
        .reply(200, minimalManifest);

      const variants = await parseHLSManifest(`${baseUrl}/minimal.m3u8`);

      expect(variants).toHaveLength(1);
      expect(variants[0]).toMatchObject({
        url: 'https://cdn.example.com/stream.m3u8',
        bitrate: 3000000,
        resolution: 'unknown',
        width: 0,
        height: 0,
        codecs: [],
        videoCodec: 'unknown',
        audioCodec: 'unknown',
        frameRate: 0,
        manifestType: 'hls'
      });
    });

    it('parses frame rate from decimal and integer values', async () => {
      const frameRateManifest = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=3000000,FRAME-RATE=29.97
https://cdn.example.com/2997.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=4000000,FRAME-RATE=30
https://cdn.example.com/30.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,FRAME-RATE=59.94
https://cdn.example.com/5994.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=6000000,FRAME-RATE=60
https://cdn.example.com/60.m3u8`;

      nock(baseUrl)
        .get('/framerate.m3u8')
        .reply(200, frameRateManifest);

      const variants = await parseHLSManifest(`${baseUrl}/framerate.m3u8`);

      expect(variants).toHaveLength(4);
      expect(variants[0].frameRate).toBe(29.97);
      expect(variants[1].frameRate).toBe(30);
      expect(variants[2].frameRate).toBe(59.94);
      expect(variants[3].frameRate).toBe(60);
    });
  });

  describe('parseDASHManifest', () => {
    const dashManifest = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" mediaPresentationDuration="PT30M" minBufferTime="PT2S" profiles="urn:mpeg:dash:profile:isoff-live:2011" type="static">
  <Period id="0" start="PT0S">
    <AdaptationSet id="0" contentType="video" segmentAlignment="true" bitstreamSwitching="true">
      <Representation id="0" mimeType="video/mp4" codecs="avc1.4d401f" width="1280" height="720" frameRate="30" bandwidth="2500000">
        <BaseURL>720p/</BaseURL>
        <SegmentTemplate timescale="90000" duration="90000" media="seg-$Number$.m4s" initialization="init.mp4"/>
      </Representation>
      <Representation id="1" mimeType="video/mp4" codecs="avc1.4d401f" width="1920" height="1080" frameRate="60" bandwidth="5000000">
        <BaseURL>1080p/</BaseURL>
        <SegmentTemplate timescale="90000" duration="90000" media="seg-$Number$.m4s" initialization="init.mp4"/>
      </Representation>
      <Representation id="2" mimeType="video/mp4" codecs="hev1.1.6.L153.B0" width="3840" height="2160" frameRate="30" bandwidth="8000000">
        <BaseURL>4k/</BaseURL>
        <SegmentTemplate timescale="90000" duration="90000" media="seg-$Number$.m4s" initialization="init.mp4"/>
      </Representation>
    </AdaptationSet>
    <AdaptationSet id="1" contentType="audio" segmentAlignment="true" bitstreamSwitching="true" lang="en">
      <Representation id="3" mimeType="audio/mp4" codecs="mp4a.40.2" bandwidth="128000" audioSamplingRate="48000">
        <BaseURL>audio/</BaseURL>
        <SegmentTemplate timescale="48000" duration="96000" media="seg-$Number$.m4s" initialization="init.mp4"/>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

    it('handles multiple Representation elements with video and audio', async () => {
      nock(baseUrl)
        .get('/manifest.mpd')
        .reply(200, dashManifest, { 'Content-Type': 'application/dash+xml' });

      const variants = await parseDASHManifest(`${baseUrl}/manifest.mpd`);

      expect(variants).toHaveLength(3);
      
      const v720 = variants.find(v => v.resolution === '1280x720');
      expect(v720).toEqual({
        url: 'https://cdn.example.com/720p/',
        bitrate: 2500000,
        resolution: '1280x720',
        width: 1280,
        height: 720,
        codecs: ['avc1.4d401f', 'mp4a.40.2'],
        videoCodec: 'avc1.4d401f',
        audioCodec: 'mp4a.40.2',
        frameRate: 30,
        manifestType: 'dash',
        segmentTemplate: 'seg-$Number$.m4s',
        initialization: 'init.mp4',
        timescale: 90000,
        duration: 90000
      });

      const v1080 = variants.find(v => v.resolution === '1920x1080');
      expect(v1080).toEqual({
        url: 'https://cdn.example.com/1080p/',
        bitrate: 5000000,
        resolution: '1920x1080',
        width: 1920,
        height: 1080,
        codecs: ['avc1.4d401f', 'mp4a.40.2'],
        videoCodec: 'avc1.4d401f',
        audioCodec: 'mp4a.40.2',
        frameRate: 60,
        manifestType: 'dash',
        segmentTemplate: 'seg-$Number$.m4s',
        initialization: 'init.mp4',
        timescale: 90000,
        duration: 90000
      });

      const v4k = variants.find(v => v.resolution === '3840x2160');
      expect(v4k).toEqual({
        url: 'https://cdn.example.com/4k/',
        bitrate: 8000000,
        resolution: '3840x2160',
        width: 3840,
        height: 2160,
        codecs: ['hev1.1.6.L153.B0', 'mp4a.40.2'],
        videoCodec: 'hev1.1.6.L153.B0',
        audioCodec: 'mp4a.40.2',
        frameRate: 30,
        manifestType: 'dash',
        segmentTemplate: 'seg-$Number$.m4s',
        initialization: 'init.mp4',
        timescale: 90000,
        duration: 90000
      });
    });

    it('handles DASH manifest with SegmentList instead of SegmentTemplate', async () => {
      const dashSegmentList = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static">
  <Period>
    <AdaptationSet contentType="video">
      <Representation id="0" mimeType="video/mp4" codecs="avc1.4d401f" width="1280" height="720" bandwidth="2500000">
        <BaseURL>720p/</BaseURL>
        <SegmentList timescale="90000" duration="90000">
          <Initialization sourceURL="init.mp4"/>
          <SegmentURL media="seg-1.m4s"/>
          <SegmentURL media="seg-2.m4s"/>
        </SegmentList>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

      nock(baseUrl)
        .get('/segmentlist.mpd')
        .reply(200, dashSegmentList, { 'Content-Type': 'application/dash+xml' });

      const variants = await parseDASHManifest(`${baseUrl}/segmentlist.mpd`);

      expect(variants).toHaveLength(1);
      expect(variants[0]).toMatchObject({
        url: 'https://cdn.example.com/720p/',
        bitrate: 2500000,
        resolution: '1280x720',
        segmentType: 'SegmentList',
        segments: ['seg-1.m4s', 'seg-2.m4s'],
        initialization: 'init.mp4'
      });
    });
  });

  describe('scoreVariants', () => {
    const variants = [
      { bitrate: 1200000, resolution: '854x480', width: 854, height: 480, videoCodec: 'avc1.4d401f', frameRate: 30, manifestType: 'hls' },
      { bitrate: 2500000, resolution: '1280x720', width: 1280, height: 720, videoCodec: 'avc1.4d401f', frameRate: 30, manifestType: 'hls' },
      { bitrate: 5000000, resolution: '1920x1080', width: 1920, height: 1080, videoCodec: 'avc1.4d401f', frameRate: