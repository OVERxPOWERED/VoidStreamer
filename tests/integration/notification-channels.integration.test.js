const nock = require('nock');
const fs = require('fs').promises;
const path = require('path');
const { DeliveryManager } = require('../../src/notification/delivery-manager');
const { SlackChannel } = require('../../src/notification/channels/slack-channel');
const { EmailChannel } = require('../../src/notification/channels/email-channel');
const { WebhookChannel } = require('../../src/notification/channels/webhook-channel');
const { DeadLetterQueue } = require('../../src/notification/dead-letter-queue');
const { MetricsCollector } = require('../../src/notification/metrics-collector');

jest.mock('nodemailer', () => ({
  createTransport: jest.fn(() => ({
    sendMail: jest.fn(),
    verify: jest.fn().mockResolvedValue(true),
  })),
}));

const nodemailer = require('nodemailer');

describe('Notification Channels Integration Tests', () => {
  let deliveryManager;
  let slackChannel;
  let emailChannel;
  let webhookChannel;
  let dlq;
  let metricsCollector;
  const testDlqPath = path.join(__dirname, '..', 'fixtures', 'test-dlq.json');
  const testHistoryPath = path.join(__dirname, '..', 'fixtures', 'test-history.json');

  beforeAll(() => {
    nock.disableNetConnect();
    nock.enableNetConnect('127.0.0.1');
  });

  afterAll(() => {
    nock.enableNetConnect();
    nock.cleanAll();
  });

  beforeEach(async () => {
    nock.cleanAll();
    
    await fs.mkdir(path.dirname(testDlqPath), { recursive: true });
    await fs.mkdir(path.dirname(testHistoryPath), { recursive: true });
    await fs.writeFile(testDlqPath, '[]');
    await fs.writeFile(testHistoryPath, '[]');

    dlq = new DeadLetterQueue({ filePath: testDlqPath, maxRetries: 3 });
    metricsCollector = new MetricsCollector();
    
    slackChannel = new SlackChannel({
      webhookUrl: 'https://hooks.slack.com/services/TEST/TEST/TEST',
      maxRetries: 3,
      retryDelay: 10,
      dlq,
      metrics: metricsCollector,
    });

    emailChannel = new EmailChannel({
      host: 'smtp.test.com',
      port: 587,
      secure: false,
      auth: { user: 'test@test.com', pass: 'password' },
      from: 'alerts@test.com',
      maxRetries: 3,
      retryDelay: 10,
      dlq,
      metrics: metricsCollector,
    });

    webhookChannel = new WebhookChannel({
      url: 'https://webhook.test.com/notify',
      headers: { 'X-API-Key': 'test-key' },
      timeout: 5000,
      maxRetries: 3,
      retryDelay: 10,
      dlq,
      metrics: metricsCollector,
    });

    deliveryManager = new DeliveryManager({
      channels: [slackChannel, emailChannel, webhookChannel],
      historyPath: testHistoryPath,
      metrics: metricsCollector,
    });

    jest.useFakeTimers();
  });

  afterEach(async () => {
    jest.useRealTimers();
    await fs.writeFile(testDlqPath, '[]');
    await fs.writeFile(testHistoryPath, '[]');
  });

  describe('Slack Channel', () => {
    const slackWebhookUrl = 'https://hooks.slack.com/services/TEST/TEST/TEST';

    test('delivers successfully with blocks and attachments', async () => {
      const scope = nock(slackWebhookUrl)
        .post('', (body) => {
          expect(body).toHaveProperty('blocks');
          expect(body.blocks).toBeInstanceOf(Array);
          expect(body.blocks.length).toBeGreaterThan(0);
          expect(body).toHaveProperty('attachments');
          expect(body.attachments).toBeInstanceOf(Array);
          return true;
        })
        .reply(200, 'ok');

      const notification = {
        id: 'notif-001',
        type: 'alert',
        severity: 'critical',
        title: 'Critical Alert',
        message: 'Disk usage exceeded 90%',
        metadata: { host: 'server-01', disk: '/dev/sda1', usage: '95%' },
        timestamp: new Date().toISOString(),
      };

      const result = await slackChannel.send(notification);

      expect(result.success).toBe(true);
      expect(result.channel).toBe('slack');
      expect(result.attempts).toBe(1);
      scope.done();
    });

    test('retries on 429 rate limit and succeeds', async () => {
      const scope = nock(slackWebhookUrl)
        .post('')
        .reply(429, '', { 'Retry-After': '1' })
        .post('')
        .reply(200, 'ok');

      const notification = {
        id: 'notif-002',
        type: 'alert',
        severity: 'warning',
        title: 'Warning Alert',
        message: 'High memory usage',
        timestamp: new Date().toISOString(),
      };

      const sendPromise = slackChannel.send(notification);
      
      await jest.runAllTimersAsync();
      
      const result = await sendPromise;

      expect(result.success).toBe(true);
      expect(result.attempts).toBe(2);
      expect(result.retryHistory).toHaveLength(1);
      expect(result.retryHistory[0].statusCode).toBe(429);
      scope.done();
    });

    test('retries on 5xx server error and succeeds', async () => {
      const scope = nock(slackWebhookUrl)
        .post('')
        .reply(503, 'Service Unavailable')
        .post('')
        .reply(500, 'Internal Server Error')
        .post('')
        .reply(200, 'ok');

      const notification = {
        id: 'notif-003',
        type: 'alert',
        severity: 'info',
        title: 'Info Alert',
        message: 'Deployment completed',
        timestamp: new Date().toISOString(),
      };

      const sendPromise = slackChannel.send(notification);
      
      await jest.runAllTimersAsync();
      
      const result = await sendPromise;

      expect(result.success).toBe(true);
      expect(result.attempts).toBe(3);
      expect(result.retryHistory).toHaveLength(2);
      scope.done();
    });

    test('moves to DLQ after max retries exhausted', async () => {
      const scope = nock(slackWebhookUrl)
        .post('')
        .times(3)
        .reply(500, 'Internal Server Error');

      const notification = {
        id: 'notif-004',
        type: 'alert',
        severity: 'critical',
        title: 'Failed Alert',
        message: 'This will fail',
        timestamp: new Date().toISOString(),
      };

      const result = await slackChannel.send(notification);

      expect(result.success).toBe(false);
      expect(result.attempts).toBe(3);
      expect(result.error).toBeDefined();
      expect(result.error.code).toBe('MAX_RETRIES_EXCEEDED');

      const dlqContents = await dlq.getAll();
      expect(dlqContents).toHaveLength(1);
      expect(dlqContents[0].notification.id).toBe('notif-004');
      expect(dlqContents[0].channel).toBe('slack');
      expect(dlqContents[0].error).toBeDefined();
      expect(dlqContents[0].attempts).toBe(3);
      scope.done();
    });

    test('handles network timeout errors', async () => {
      const scope = nock(slackWebhookUrl)
        .post('')
        .times(3)
        .delayConnection(10000)
        .reply(200, 'ok');

      const notification = {
        id: 'notif-005',
        type: 'alert',
        severity: 'warning',
        title: 'Timeout Alert',
        message: 'Request timeout',
        timestamp: new Date().toISOString(),
      };

      const timeoutChannel = new SlackChannel({
        webhookUrl: slackWebhookUrl,
        maxRetries: 3,
        retryDelay: 10,
        timeout: 100,
        dlq,
        metrics: metricsCollector,
      });

      const result = await timeoutChannel.send(notification);

      expect(result.success).toBe(false);
      expect(result.error.code).toBe('MAX_RETRIES_EXCEEDED');
      scope.done();
    });
  });

  describe('Email Channel', () => {
    let mockTransporter;

    beforeEach(() => {
      mockTransporter = {
        sendMail: jest.fn(),
        verify: jest.fn().mockResolvedValue(true),
      };
      nodemailer.createTransport.mockReturnValue(mockTransporter);
    });

    test('sends email with template rendering', async () => {
      mockTransporter.sendMail.mockResolvedValue({
        messageId: '<test-message-id@test.com>',
        response: '250 OK',
      });

      const notification = {
        id: 'notif-006',
        type: 'alert',
        severity: 'critical',
        title: 'Database Down',
        message: 'Primary database is unreachable',
        metadata: { database: 'primary-db', region: 'us-east-1' },
        timestamp: new Date().toISOString(),
      };

      const recipients = ['admin@test.com', 'oncall@test.com'];

      const result = await emailChannel.send(notification, { recipients });

      expect(result.success).toBe(true);
      expect(result.channel).toBe('email');
      expect(mockTransporter.sendMail).toHaveBeenCalledTimes(1);
      
      const callArgs = mockTransporter.sendMail.mock.calls[0][0];
      expect(callArgs.to).toBe('admin@test.com, oncall@test.com');
      expect(callArgs.subject).toContain('Database Down');
      expect(callArgs.html).toContain('Database Down');
      expect(callArgs.html).toContain('Primary database is unreachable');
      expect(callArgs.html).toContain('primary-db');
      expect(callArgs.text).toContain('Database Down');
    });

    test('handles authentication error', async () => {
      const authError = new Error('Invalid login');
      authError.code = 'EAUTH';
      mockTransporter.sendMail.mockRejectedValue(authError);

      const notification = {
        id: 'notif-007',
        type: 'alert',
        severity: 'warning',
        title: 'Auth Test',
        message: 'Testing auth error',
        timestamp: new Date().toISOString(),
      };

      const result = await emailChannel.send(notification, { recipients: ['test@test.com'] });

      expect(result.success).toBe(false);
      expect(result.error.code).toBe('EAUTH');
      expect(result.attempts).toBe(3);
    });

    test('handles connection refused error', async () => {
      const connError = new Error('Connection refused');
      connError.code = 'ECONNREFUSED';
      mockTransporter.sendMail.mockRejectedValue(connError);

      const notification = {
        id: 'notif-008',
        type: 'alert',
        severity: 'info',
        title: 'Connection Test',
        message: 'Testing connection error',
        timestamp: new Date().toISOString(),
      };

      const result = await emailChannel.send(notification, { recipients: ['test@test.com'] });

      expect(result.success).toBe(false);
      expect(result.error.code).toBe('ECONNREFUSED');
    });

    test('handles template rendering with missing metadata gracefully', async () => {
      mockTransporter.sendMail.mockResolvedValue({
        messageId: '<test-message-id-2@test.com>',
        response: '250 OK',
      });

      const notification = {
        id: 'notif-009',
        type: 'alert',
        severity: 'critical',
        title: 'Minimal Alert',
        message: 'Alert with no metadata',
        timestamp: new Date().toISOString(),
      };

      const result = await emailChannel.send(notification, { recipients: ['test@test.com'] });

      expect(result.success).toBe(true);
      const callArgs = mockTransporter.sendMail.mock.calls[0][0];
      expect(callArgs.html).toContain('Minimal Alert');
      expect(callArgs.html).toContain('Alert with no metadata');
    });

    test('sends to multiple recipients individually', async () => {
      mockTransporter.sendMail
        .mockResolvedValueOnce({ messageId: '<id-1>', response: '250 OK' })
        .mockResolvedValueOnce({ messageId: '<id-2>', response: '250 OK' })
        .mockResolvedValueOnce({ messageId: '<id-3>', response: '250 OK' });

      const notification = {
        id: 'notif-010',
        type: 'alert',
        severity: 'warning',
        title: 'Multi-recipient',
        message: 'Test multiple recipients',
        timestamp: new Date().toISOString(),
      };

      const result = await emailChannel.send(notification, { 
        recipients: ['a@test.com', 'b@test.com', 'c@test.com'] 
      });

      expect(result.success).toBe(true);
      expect(mockTransporter.sendMail).toHaveBeenCalledTimes(3);
    });
  });

  describe('Webhook Channel', () => {
    const webhookUrl = 'https://webhook.test.com/notify';

    test('delivers JSON payload successfully', async () => {
      const scope = nock(webhookUrl)
        .post('', (body) => {
          expect(body).toHaveProperty('id', 'notif-011');
          expect(body).toHaveProperty('type', 'alert');
          expect(body).toHaveProperty('severity', 'critical');
          expect(body).toHaveProperty('title', 'Webhook Test');
          expect(body).toHaveProperty('message', 'Testing webhook delivery');
          expect(body).toHaveProperty('timestamp');
          expect(body).toHaveProperty('metadata');
          expect(body.metadata).toHaveProperty('source', 'integration-test');
          return true;
        })
        .reply(200, { received: true, id: 'webhook-ack-001' });

      const notification = {
        id: 'notif-011',
        type: 'alert',
        severity: 'critical',
        title: 'Webhook Test',
        message: 'Testing webhook delivery',
        metadata: { source: 'integration-test' },
        timestamp: new Date().toISOString(),
      };

      const result = await webhookChannel.send(notification);

      expect(result.success).toBe(true);
      expect(result.channel).toBe('webhook');
      expect(result.response).toEqual({ received: true, id: 'webhook-ack-001' });
      scope.done();
    });

    test('includes custom headers in request', async () => {
      const scope = nock(webhookUrl, {
        reqheaders: {
          'x-api-key': 'test-key',
          'content-type': 'application/json',
          'user-agent': expect.stringContaining('notification-service'),
        },
      })
        .post('')
        .reply(200, { success: true });

      const notification = {
        id: 'notif-012',
        type: 'event',
        severity: 'info',
        title: 'Header Test',
        message: 'Testing custom headers',
        timestamp: new Date().toISOString(),
      };

      const result = await webhookChannel.send(notification);

      expect(result.success).toBe(true);
      scope.done();
    });

    test('retries on 5xx and succeeds', async () => {
      const scope = nock(webhookUrl)
        .post('')
        .reply(502, 'Bad Gateway')
        .post('')
        .reply(200, { success: true });

      const notification = {
        id: 'notif-013',
        type: 'alert',
        severity: 'warning',
        title: 'Retry Test',
        message: 'Testing retry behavior',
        timestamp: new Date().toISOString(),
      };

      const sendPromise = webhookChannel.send(notification);
      await jest.runAllTimersAsync();
      const result = await sendPromise;

      expect(result.success).toBe(true);
      expect(result.attempts).toBe(2);
      scope.done();
    });

    test('moves to DLQ after max retries', async () => {
      const scope = nock(webhookUrl)
        .