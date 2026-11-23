import StreamScraperService from './stream-scraper-service.js';
import StreamHealthMonitorService from './stream-health-monitor-service.js';
import QueryCacheService from './query-cache-service.js';
import StreamQualityService from './stream-quality-service.js';
import StreamRecordingService from './stream-recording-service.js';
import StreamSchedulerService from './stream-scheduler-service.js';
import MetricsAggregatorService from './metrics-aggregator-service.js';
import AlertingService from './alerting-service.js';
import { AlertSeverity, AlertCategory } from './alerting-types.js';

class StreamServiceOrchestrator {
  #scraperService;
  #healthMonitorService;
  #cacheService;
  #qualityService;
  #recordingService;
  #schedulerService;
  #metricsAggregator;
  #alertingService;
  #metrics;
  #eventHandlers;
  #healthMonitoringActive;
  #recordingStreamIds;
  #initialized;

  constructor(options = {}) {
    this.#scraperService = options.scraperService ?? new StreamScraperService();
    this.#healthMonitorService = options.healthMonitorService ?? new StreamHealthMonitorService(options.healthMonitorConfig);
    this.#cacheService = options.cacheService ?? new QueryCacheService();
    this.#qualityService = options.qualityService ?? new StreamQualityService();
    this.#recordingService = options.recordingService ?? new StreamRecordingService();
    
    const schedulerConfig = options.schedulerConfig ?? {
      maxConcurrentRecordings: 3,
      defaultRetryAttempts: 3,
      defaultRetryDelay: 5000,
      timezone: 'UTC'
    };
    this.#schedulerService = new StreamSchedulerService(this.#recordingService, schedulerConfig);
    
    this.#metricsAggregator = new MetricsAggregatorService(
      this.#schedulerService.circuitBreakers,
      this.#cacheService,
      this.#healthMonitorService,
      this.#schedulerService
    );

    const alertingConfig = options.alertingConfig ?? this.#getDefaultAlertingConfig();
    this.#alertingService = new AlertingService(
      this.#metricsAggregator,
      this.#createDefaultAlertRules(),
      alertingConfig.notificationChannels
    );
    
    this.#metrics = {
      cacheHits: 0,
      cacheMisses: 0,
      healthChecks: { healthy: 0, unhealthy: 0, errors: 0 },
      scrapes: { success: 0, failure: 0 },
      retries: 0,
      totalRequests: 0,
      qualityRequests: 0,
      recordingRequests: 0,
      schedulerEvents: { triggered: 0, completed: 0, failed: 0 }
    };
    
    this.#eventHandlers = new Map();
    this.#healthMonitoringActive = false;
    this.#recordingStreamIds = new Set();
    this.#initialized = false;
    
    this.#setupSchedulerEventForwarding();
    this.#setupHealthMonitorEventForwarding();
    this.#setupRecordingCoordination();
    this.#setupMetricsAggregatorEventForwarding();
    this.#setupAlertingEventForwarding();
  }

  #getDefaultAlertingConfig() {
    return {
      notificationChannels: [
        ...(process.env.ALERT_WEBHOOK_URL ? [{
          id: 'default-webhook',
          type: 'webhook',
          config: { url: process.env.ALERT_WEBHOOK_URL },
          enabled: true
        }] : []),
        ...(process.env.ALERT_SLACK_WEBHOOK_URL ? [{
          id: 'slack-webhook',
          type: 'slack',
          config: { url: process.env.ALERT_SLACK_WEBHOOK_URL },
          enabled: true
        }] : []),
        ...(process.env.ALERT_EMAIL_TO ? [{
          id: 'email-notifications',
          type: 'email',
          config: { 
            to: process.env.ALERT_EMAIL_TO.split(','),
            from: process.env.ALERT_EMAIL_FROM || 'alerts@stream-service.local'
          },
          enabled: true
        }] : [])
      ],
      evaluationInterval: parseInt(process.env.ALERT_EVALUATION_INTERVAL, 10) || 30000,
      defaultCooldown: parseInt(process.env.ALERT_DEFAULT_COOLDOWN, 10) || 300000
    };
  }

  #createDefaultAlertRules() {
    return [
      {
        id: 'circuit-breaker-open',
        name: 'Circuit Breaker Open',
        description: 'Alert when any circuit breaker is in OPEN state',
        category: AlertCategory.CIRCUIT_BREAKER,
        severity: AlertSeverity.CRITICAL,
        condition: (metrics) => {
          const breakers = metrics.circuitBreakers || {};
          return Object.values(breakers).some(b => b.state === 'OPEN');
        },
        cooldown: 60000,
        enabled: true,
        metadata: { runbook: 'https://runbooks.example.com/circuit-breaker-open' }
      },
      {
        id: 'cache-hit-rate-low',
        name: 'Cache Hit Rate Below Threshold',
        description: 'Alert when cache hit rate drops below 50%',
        category: AlertCategory.CACHE,
        severity: AlertSeverity.WARNING,
        condition: (metrics) => {
          const cache = metrics.cache || {};
          const hitRate = cache.hitRate ?? 1;
          return hitRate < 0.5;
        },
        cooldown: 300000,
        enabled: true,
        metadata: { runbook: 'https://runbooks.example.com/cache-hit-rate-low' }
      },
      {
        id: 'scheduler-backlog-high',
        name: 'Scheduler Backlog High',
        description: 'Alert when scheduler has more than 10 pending tasks',
        category: AlertCategory.SCHEDULER,
        severity: AlertSeverity.WARNING,
        condition: (metrics) => {
          const scheduler = metrics.scheduler || {};
          return (scheduler.pendingTasks ?? 0) > 10;
        },
        cooldown: 180000,
        enabled: true,
        metadata: { runbook: 'https://runbooks.example.com/scheduler-backlog-high' }
      },
      {
        id: 'health-check-failures',
        name: 'Health Check Failures',
        description: 'Alert when health check error rate exceeds threshold',
        category: AlertCategory.HEALTH_CHECK,
        severity: AlertSeverity.CRITICAL,
        condition: (metrics) => {
          const health = metrics.healthChecks || {};
          const total = (health.healthy ?? 0) + (health.unhealthy ?? 0) + (health.errors ?? 0);
          if (total === 0) return false;
          const errorRate = (health.errors ?? 0) / total;
          return errorRate > 0.2;
        },
        cooldown: 120000,
        enabled: true,
        metadata: { runbook: 'https://runbooks.example.com/health-check-failures' }
      },
      {
        id: 'recording-failure-rate',
        name: 'Recording Failure Rate High',
        description: 'Alert when recording failure rate exceeds 20%',
        category: AlertCategory.RECORDING,
        severity: AlertSeverity.WARNING,
        condition: (metrics) => {
          const recording = metrics.recording || {};
          const total = (recording.success ?? 0) + (recording.failed ?? 0);
          if (total === 0) return false;
          const failureRate = (recording.failed ?? 0) / total;
          return failureRate > 0.2;
        },
        cooldown: 300000,
        enabled: true,
        metadata: { runbook: 'https://runbooks.example.com/recording-failure-rate' }
      },
      {
        id: 'scraper-failure-rate',
        name: 'Scraper Failure Rate High',
        description: 'Alert when scraper failure rate exceeds 30%',
        category: AlertCategory.SCRAPER,
        severity: AlertSeverity.WARNING,
        condition: (metrics) => {
          const scraper = metrics.scraper || {};
          const total = (scraper.success ?? 0) + (scraper.failure ?? 0);
          if (total === 0) return false;
          const failureRate = (scraper.failure ?? 0) / total;
          return failureRate > 0.3;
        },
        cooldown: 180000,
        enabled: true,
        metadata: { runbook: 'https://runbooks.example.com/scraper-failure-rate' }
      }
    ];
  }

  #setupSchedulerEventForwarding() {
    this.#schedulerService.on('schedule:triggered', (schedule) => {
      this.#metrics.schedulerEvents.triggered++;
      this.#emit('scheduler:schedule:triggered', schedule);
    });
    
    this.#schedulerService.on('schedule:completed', (result) => {
      this.#metrics.schedulerEvents.completed++;
      this.#emit('scheduler:schedule:completed', result);
    });
    
    this.#schedulerService.on('schedule:failed', (error) => {
      this.#metrics.schedulerEvents.failed++;
      this.#emit('scheduler:schedule:failed', error);
    });
    
    this.#schedulerService.on('schedule:added', (schedule) => {
      this.#emit('scheduler:schedule:added', schedule);
    });
    
    this.#schedulerService.on('schedule:removed', (scheduleId) => {
      this.#emit('scheduler:schedule:removed', scheduleId);
    });
  }

  #setupHealthMonitorEventForwarding() {
    this.#healthMonitorService.on('healthMetricsUpdated', (metrics) => {
      this.#metrics.healthChecks.healthy = metrics.healthy ?? this.#metrics.healthChecks.healthy;
      this.#metrics.healthChecks.unhealthy = metrics.unhealthy ?? this.#metrics.healthChecks.unhealthy;
      this.#metrics.healthChecks.errors = metrics.errors ?? this.#metrics.healthChecks.errors;
      this.#emit('orchestrator:healthMetricsUpdated', metrics);
    });

    this.#healthMonitorService.on('healthCheckCompleted', (result) => {
      this.#emit('orchestrator:healthCheckCompleted', result);
    });

    this.#healthMonitorService.on('healthCheckError', (error) => {
      this.#metrics.healthChecks.errors++;
      this.#emit('orchestrator:healthCheckError', error);
    });
  }

  #setupRecordingCoordination() {
    this.#recordingService.on('recording:started', (recording) => {
      this.#recordingStreamIds.add(recording.streamId);
      this.#metrics.recordingRequests++;
      this.#emit('orchestrator:recording:started', recording);
    });

    this.#recordingService.on('recording:completed', (recording) => {
      this.#recordingStreamIds.delete(recording.streamId);
      this.#emit('orchestrator:recording:completed', recording);
    });

    this.#recordingService.on('recording:failed', (error) => {
      this.#emit('orchestrator:recording:failed', error);
    });

    this.#recordingService.on('recording:stopped', (recording) => {
      this.#recordingStreamIds.delete(recording.streamId);
      this.#emit('orchestrator:recording:stopped', recording);
    });
  }

  #setupMetricsAggregatorEventForwarding() {
    this.#metricsAggregator.on('metrics:aggregated', (metrics) => {
      this.#emit('orchestrator:metrics:aggregated', metrics);
    });

    this.#metricsAggregator.on('metrics:error', (error) => {
      this.#emit('orchestrator:metrics:error', error);
    });
  }

  #setupAlertingEventForwarding() {
    this.#alertingService.on('alert:fired', (alert) => {
      this.#emit('orchestrator:alert:fired', alert);
    });

    this.#alertingService.on('alert:resolved', (alert) => {
      this.#emit('orchestrator:alert:resolved', alert);
    });

    this.#alertingService.on('alert:acknowledged', (alert) => {
      this.#emit('orchestrator:alert:acknowledged', alert);
    });

    this.#alertingService.on('notification:sent', (notification) => {
      this.#emit('orchestrator:notification:sent', notification);
    });

    this.#alertingService.on('notification:failed', (error) => {
      this.#emit('orchestrator:notification:failed', error);
    });

    this.#alertingService.on('rule:added', (rule) => {
      this.#emit('orchestrator:alert:rule:added', rule);
    });

    this.#alertingService.on('rule:removed', (ruleId) => {
      this.#emit('orchestrator:alert:rule:removed', ruleId);
    });

    this.#alertingService.on('channel:added', (channel) => {
      this.#emit('orchestrator:alert:channel:added', channel);
    });

    this.#alertingService.on('channel:removed', (channelId) => {
      this.#emit('orchestrator:alert:channel:removed', channelId);
    });
  }

  #emit(event, data) {
    const handlers = this.#eventHandlers.get(event) || [];
    for (const handler of handlers) {
      try {
        handler(data);
      } catch (error) {
        console.error(`Error in event handler for ${event}:`, error);
      }
    }
  }

  on(event, handler) {
    if (!this.#eventHandlers.has(event)) {
      this.#eventHandlers.set(event, []);
    }
    this.#eventHandlers.get(event).push(handler);
    return () => this.off(event, handler);
  }

  off(event, handler) {
    const handlers = this.#eventHandlers.get(event) || [];
    const index = handlers.indexOf(handler);
    if (index !== -1) {
      handlers.splice(index, 1);
    }
  }

  async initialize() {
    if (this.#initialized) {
      return;
    }

    await this.#healthMonitorService.initialize();
    await this.#metricsAggregator.start();
    await this.#alertingService.start();
    await this.#schedulerService.start();
    
    this.#healthMonitoringActive = true;
    this.#initialized = true;
    
    this.#emit('orchestrator:initialized', { timestamp: new Date().toISOString() });
  }

  async shutdown() {
    if (!this.#initialized) {
      return;
    }

    this.#healthMonitoringActive = false;
    
    await this.#alertingService.stop();
    await this.#metricsAggregator.stop();
    await this.#schedulerService.stop();
    await this.#healthMonitorService.shutdown();
    
    this.#initialized = false;
    
    this.#emit('orchestrator:shutdown', { timestamp: new Date().toISOString() });
  }

  getScraperService() {
    return this.#scraperService;
  }

  getHealthMonitorService() {
    return this.#healthMonitorService;
  }

  getCacheService() {
    return this.#cacheService;
  }

  getQualityService() {
    return this.#qualityService;
  }

  getRecordingService() {
    return this.#recordingService;
  }

  getSchedulerService() {
    return this.#schedulerService;
  }

  getMetricsAggregator() {
    return this.#metricsAggregator;
  }

  getAlertingService() {
    return this.#alertingService;
  }

  addAlertRule(rule) {
    return this.#alertingService.addRule(rule);
  }

  removeAlertRule(ruleId) {
    return this.#alertingService.removeRule(ruleId);
  }

  addNotificationChannel(channel) {
    return this.#alertingService.addNotificationChannel(channel);
  }

  removeNotificationChannel(channelId) {
    return this.#alertingService.removeNotificationChannel(channelId);
  }

  getMetrics() {
    return {
      ...this.#metrics,
      alerting: this.#alertingService.getMetrics(),
      timestamp: new Date().toISOString()
    };
  }

  getHealthStatus() {
    return {
      initialized: this.#initialized,
      healthMonitoringActive: this.#healthMonitoringActive,
      activeRecordings: this.#recordingStreamIds.size,
      scheduler: this.#schedulerService.getStatus(),
      alerting: this.#alertingService.getStatus(),
      timestamp: new Date().toISOString()
    };
  }

  async getAggregatedMetrics() {
    return this.#metricsAggregator.getAggregatedMetrics();
  }

  isHealthy() {
    return this.#initialized && this.#healthMonitoringActive;
  }
}

export default StreamServiceOrchestrator;