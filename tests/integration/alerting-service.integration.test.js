const axios = require('axios');
const { AlertingService } = require('../../src/services/alerting-service');
const { MetricsAggregatorService } = require('../../src/services/metrics-aggregator-service');

jest.mock('axios');
jest.mock('../../src/services/metrics-aggregator-service');

describe('AlertingService Integration Tests', () => {
  let alertingService;
  let mockMetricsAggregator;
  let mockAxiosPost;

  const defaultConfig = {
    evaluationIntervalMs: 5000,
    defaultCooldownMs: 30000,
    notificationChannels: {
      webhook: {
        enabled: true,
        url: 'https://webhook.example.com/alerts',
        timeoutMs: 5000,
        retryAttempts: 3,
        retryDelayMs: 1000
      },
      slack: {
        enabled: true,
        webhookUrl: 'https://hooks.slack.com/services/TEST/TEST/TEST',
        timeoutMs: 5000
      },
      email: {
        enabled: false,
        smtpConfig: {}
      }
    },
    rules: [
      {
        id: 'circuit-breaker-open',
        name: 'Circuit Breaker Open',
        description: 'Fires when any circuit breaker transitions to open state',
        condition: (metrics) => {
          const breakers = metrics.circuitBreakers || {};
          return Object.values(breakers).some(b => b.state === 'open');
        },
        severity: 'critical',
        cooldownMs: 60000,
        labels: { component: 'circuit-breaker' }
      },
      {
        id: 'high-error-rate',
        name: 'High Error Rate',
        description: 'Fires when error rate exceeds threshold',
        condition: (metrics) => {
          const health = metrics.streamHealth || {};
          return Object.values(health).some(h => h.errorRate > 0.5);
        },
        severity: 'warning',
        cooldownMs: 300000,
        labels: { component: 'stream-health' }
      },
      {
        id: 'scheduler-failure',
        name: 'Scheduler Failure',
        description: 'Fires when scheduler has consecutive failures',
        condition: (metrics) => {
          const scheduler = metrics.scheduler || {};
          return scheduler.consecutiveFailures >= 3;
        },
        severity: 'critical',
        cooldownMs: 120000,
        labels: { component: 'scheduler' }
      }
    ]
  };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();

    mockMetricsAggregator = {
      getMetricsSnapshot: jest.fn(),
      on: jest.fn(),
      off: jest.fn()
    };

    MetricsAggregatorService.mockImplementation(() => mockMetricsAggregator);

    mockAxiosPost = jest.fn().mockResolvedValue({ status: 200, data: { success: true } });
    axios.post.mockImplementation(mockAxiosPost);

    alertingService = new AlertingService(defaultConfig);
  });

  afterEach(async () => {
    if (alertingService) {
      await alertingService.stop();
    }
    jest.useRealTimers();
  });

  describe('Service Lifecycle', () => {
    test('starts evaluation interval on start()', async () => {
      mockMetricsAggregator.getMetricsSnapshot.mockResolvedValue({
        circuitBreakers: {},
        streamHealth: {},
        scheduler: {}
      });

      await alertingService.start();

      expect(alertingService.isRunning).toBe(true);
      expect(mockMetricsAggregator.getMetricsSnapshot).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(defaultConfig.evaluationIntervalMs);
      await Promise.resolve();

      expect(mockMetricsAggregator.getMetricsSnapshot).toHaveBeenCalledTimes(2);
    });

    test('stops evaluation interval on stop()', async () => {
      mockMetricsAggregator.getMetricsSnapshot.mockResolvedValue({
        circuitBreakers: {},
        streamHealth: {},
        scheduler: {}
      });

      await alertingService.start();
      expect(alertingService.isRunning).toBe(true);

      await alertingService.stop();
      expect(alertingService.isRunning).toBe(false);

      const callCountBefore = mockMetricsAggregator.getMetricsSnapshot.mock.calls.length;
      jest.advanceTimersByTime(defaultConfig.evaluationIntervalMs * 2);
      await Promise.resolve();

      expect(mockMetricsAggregator.getMetricsSnapshot).toHaveBeenCalledTimes(callCountBefore);
    });

    test('does not start duplicate intervals if already running', async () => {
      mockMetricsAggregator.getMetricsSnapshot.mockResolvedValue({
        circuitBreakers: {},
        streamHealth: {},
        scheduler: {}
      });

      await alertingService.start();
      await alertingService.start();

      expect(alertingService.isRunning).toBe(true);
      jest.advanceTimersByTime(defaultConfig.evaluationIntervalMs);
      await Promise.resolve();

      expect(mockMetricsAggregator.getMetricsSnapshot).toHaveBeenCalledTimes(2);
    });

    test('handles start/stop cycle multiple times', async () => {
      mockMetricsAggregator.getMetricsSnapshot.mockResolvedValue({
        circuitBreakers: {},
        streamHealth: {},
        scheduler: {}
      });

      await alertingService.start();
      await alertingService.stop();
      await alertingService.start();
      await alertingService.stop();

      expect(alertingService.isRunning).toBe(false);
    });
  });

  describe('Rule Evaluation - Circuit Breaker Alert', () => {
    test('fires alert when circuit breaker opens', async () => {
      mockMetricsAggregator.getMetricsSnapshot
        .mockResolvedValueOnce({
          circuitBreakers: {
            'stream-1': { state: 'closed', failureCount: 0, lastFailure: null },
            'stream-2': { state: 'closed', failureCount: 0, lastFailure: null }
          },
          streamHealth: {},
          scheduler: {}
        })
        .mockResolvedValueOnce({
          circuitBreakers: {
            'stream-1': { state: 'open', failureCount: 5, lastFailure: Date.now() },
            'stream-2': { state: 'closed', failureCount: 0, lastFailure: null }
          },
          streamHealth: {},
          scheduler: {}
        });

      await alertingService.start();
      jest.advanceTimersByTime(defaultConfig.evaluationIntervalMs);
      await Promise.resolve();

      const activeAlerts = alertingService.getActiveAlerts();
      expect(activeAlerts).toHaveLength(1);
      expect(activeAlerts[0].ruleId).toBe('circuit-breaker-open');
      expect(activeAlerts[0].status).toBe('firing');
      expect(activeAlerts[0].labels.streamId).toBe('stream-1');
      expect(activeAlerts[0].severity).toBe('critical');
    });

    test('resolves alert when circuit breaker closes', async () => {
      mockMetricsAggregator.getMetricsSnapshot
        .mockResolvedValueOnce({
          circuitBreakers: {
            'stream-1': { state: 'open', failureCount: 5, lastFailure: Date.now() }
          },
          streamHealth: {},
          scheduler: {}
        })
        .mockResolvedValueOnce({
          circuitBreakers: {
            'stream-1': { state: 'closed', failureCount: 0, lastFailure: null }
          },
          streamHealth: {},
          scheduler: {}
        });

      await alertingService.start();
      jest.advanceTimersByTime(defaultConfig.evaluationIntervalMs);
      await Promise.resolve();

      let activeAlerts = alertingService.getActiveAlerts();
      expect(activeAlerts).toHaveLength(1);
      expect(activeAlerts[0].status).toBe('firing');

      jest.advanceTimersByTime(defaultConfig.evaluationIntervalMs);
      await Promise.resolve();

      activeAlerts = alertingService.getActiveAlerts();
      expect(activeAlerts).toHaveLength(0);

      const history = alertingService.getAlertHistory();
      const resolvedEvent = history.find(e => e.eventType === 'resolved');
      expect(resolvedEvent).toBeDefined();
      expect(resolvedEvent.alertId).toBe(activeAlerts[0]?.id || history[0].alertId);
    });

    test('includes correct metadata in fired alert', async () => {
      const timestamp = Date.now();
      mockMetricsAggregator.getMetricsSnapshot.mockResolvedValue({
        circuitBreakers: {
          'stream-1': { state: 'open', failureCount: 5, lastFailure: timestamp }
        },
        streamHealth: {},
        scheduler: {}
      });

      await alertingService.start();
      jest.advanceTimersByTime(defaultConfig.evaluationIntervalMs);
      await Promise.resolve();

      const alert = alertingService.getActiveAlerts()[0];
      expect(alert).toMatchObject({
        ruleId: 'circuit-breaker-open',
        ruleName: 'Circuit Breaker Open',
        severity: 'critical',
        status: 'firing',
        labels: expect.objectContaining({
          component: 'circuit-breaker',
          streamId: 'stream-1'
        }),
        annotations: expect.objectContaining({
          failureCount: 5,
          lastFailure: timestamp
        }),
        startsAt: expect.any(Number),
        endsAt: null
      });
    });
  });

  describe('Rule Evaluation - High Error Rate Alert', () => {
    test('fires alert when error rate exceeds threshold', async () => {
      mockMetricsAggregator.getMetricsSnapshot.mockResolvedValue({
        circuitBreakers: {},
        streamHealth: {
          'stream-1': { errorRate: 0.6, totalRequests: 100, failedRequests: 60 },
          'stream-2': { errorRate: 0.1, totalRequests: 100, failedRequests: 10 }
        },
        scheduler: {}
      });

      await alertingService.start();
      jest.advanceTimersByTime(defaultConfig.evaluationIntervalMs);
      await Promise.resolve();

      const activeAlerts = alertingService.getActiveAlerts();
      expect(activeAlerts).toHaveLength(1);
      expect(activeAlerts[0].ruleId).toBe('high-error-rate');
      expect(activeAlerts[0].severity).toBe('warning');
      expect(activeAlerts[0].labels.streamId).toBe('stream-1');
    });

    test('does not fire when error rate is below threshold', async () => {
      mockMetricsAggregator.getMetricsSnapshot.mockResolvedValue({
        circuitBreakers: {},
        streamHealth: {
          'stream-1': { errorRate: 0.3, totalRequests: 100, failedRequests: 30 }
        },
        scheduler: {}
      });

      await alertingService.start();
      jest.advanceTimersByTime(defaultConfig.evaluationIntervalMs);
      await Promise.resolve();

      expect(alertingService.getActiveAlerts()).toHaveLength(0);
    });
  });

  describe('Rule Evaluation - Scheduler Failure Alert', () => {
    test('fires alert when scheduler has consecutive failures', async () => {
      mockMetricsAggregator.getMetricsSnapshot.mockResolvedValue({
        circuitBreakers: {},
        streamHealth: {},
        scheduler: { consecutiveFailures: 3, lastFailure: Date.now() }
      });

      await alertingService.start();
      jest.advanceTimersByTime(defaultConfig.evaluationIntervalMs);
      await Promise.resolve();

      const activeAlerts = alertingService.getActiveAlerts();
      expect(activeAlerts).toHaveLength(1);
      expect(activeAlerts[0].ruleId).toBe('scheduler-failure');
      expect(activeAlerts[0].severity).toBe('critical');
    });

    test('does not fire when consecutive failures below threshold', async () => {
      mockMetricsAggregator.getMetricsSnapshot.mockResolvedValue({
        circuitBreakers: {},
        streamHealth: {},
        scheduler: { consecutiveFailures: 2, lastFailure: Date.now() }
      });

      await alertingService.start();
      jest.advanceTimersByTime(defaultConfig.evaluationIntervalMs);
      await Promise.resolve();

      expect(alertingService.getActiveAlerts()).toHaveLength(0);
    });
  });

  describe('Cooldown Mechanism', () => {
    test('prevents duplicate alerts within cooldown period', async () => {
      mockMetricsAggregator.getMetricsSnapshot.mockResolvedValue({
        circuitBreakers: {
          'stream-1': { state: 'open', failureCount: 5, lastFailure: Date.now() }
        },
        streamHealth: {},
        scheduler: {}
      });

      await alertingService.start();

      jest.advanceTimersByTime(defaultConfig.evaluationIntervalMs);
      await Promise.resolve();

      jest.advanceTimersByTime(defaultConfig.evaluationIntervalMs);
      await Promise.resolve();

      jest.advanceTimersByTime(defaultConfig.evaluationIntervalMs);
      await Promise.resolve();

      const activeAlerts = alertingService.getActiveAlerts();
      expect(activeAlerts).toHaveLength(1);

      const history = alertingService.getAlertHistory();
      const firedEvents = history.filter(e => e.eventType === 'fired');
      expect(firedEvents).toHaveLength(1);
    });

    test('allows new alert after cooldown expires', async () => {
      const ruleCooldown = 60000;
      mockMetricsAggregator.getMetricsSnapshot
        .mockResolvedValueOnce({
          circuitBreakers: { 'stream-1': { state: 'open', failureCount: 5, lastFailure: Date.now() } },
          streamHealth: {},
          scheduler: {}
        })
        .mockResolvedValueOnce({
          circuitBreakers: { 'stream-1': { state: 'closed', failureCount: 0, lastFailure: null } },
          streamHealth: {},
          scheduler: {}
        })
        .mockResolvedValueOnce({
          circuitBreakers: { 'stream-1': { state: 'open', failureCount: 5, lastFailure: Date.now() } },
          streamHealth: {},
          scheduler: {}
        });

      await alertingService.start();

      jest.advanceTimersByTime(defaultConfig.evaluationIntervalMs);
      await Promise.resolve();

      jest.advanceTimersByTime(defaultConfig.evaluationIntervalMs);
      await Promise.resolve();

      jest.advanceTimersByTime(ruleCooldown + 1000);
      jest.advanceTimersByTime(defaultConfig.evaluationIntervalMs);
      await Promise.resolve();

      const history = alertingService.getAlertHistory();
      const firedEvents = history.filter(e => e.eventType === 'fired');
      expect(firedEvents).toHaveLength(2);
    });

    test('uses rule-specific cooldown over default', async () => {
      const customConfig = {
        ...defaultConfig,
        defaultCooldownMs: 10000,
        rules: [{
          ...defaultConfig.rules[0],
          cooldownMs: 120000
        }]
      };

      const customService = new AlertingService(customConfig);
      mockMetricsAggregator.getMetricsSnapshot.mockResolvedValue({
        circuitBreakers: { 'stream-1': { state: 'open', failureCount: 5, lastFailure: Date.now() } },
        streamHealth: {},
        scheduler: {}
      });

      await customService.start();

      jest.advanceTimersByTime(customConfig.evaluationIntervalMs);
      await Promise.resolve();

      jest.advanceTimersByTime(15000);
      jest.advanceTimersByTime(customConfig.evaluationIntervalMs);
      await Promise.resolve();

      const history = customService.getAlertHistory();
      const firedEvents = history.filter(e => e.eventType === 'fired');
      expect(firedEvents).toHaveLength(1);

      await customService.stop();
    });
  });

  describe('Notification Delivery - Webhook', () => {
    test('sends webhook notification with correct payload structure', async () => {
      mockMetricsAggregator.getMetricsSnapshot.mockResolvedValue({
        circuitBreakers: { 'stream-1': { state: 'open', failureCount: 5, lastFailure: Date.now() } },
        streamHealth: {},
        scheduler: {}
      });

      await alertingService.start();
      jest.advanceTimersByTime(defaultConfig.evaluationIntervalMs);
      await Promise.resolve();

      await jest.runAllTimersAsync();

      expect(mockAxiosPost).toHaveBeenCalledTimes(1);
      const callArgs = mockAxiosPost.mock.calls[0];
      expect(callArgs[0]).toBe('https://webhook.example.com/alerts');
      expect(callArgs[1]).toMatchObject({
        alerts: expect.arrayContaining([
          expect.objectContaining({
            ruleId: 'circuit-breaker-open',
            ruleName: 'Circuit Breaker Open',
            severity: 'critical',
            status: 'firing',
            labels: expect.objectContaining({
              component: 'circuit-breaker',
              streamId: 'stream-1'
            }),
            annotations: expect.any(Object),
            startsAt: expect.any(Number),
            endsAt: null,
            generatorURL: expect.stringContaining('alert