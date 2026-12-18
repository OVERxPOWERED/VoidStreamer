const fs = require('fs').promises;
const path = require('path');
const { EventEmitter } = require('events');

class NotificationDeliveryManager extends EventEmitter {
  constructor(options = {}) {
    super();
    
    this.channels = new Map();
    this.historyService = options.historyService;
    this.deadLetterQueuePath = options.deadLetterQueuePath || path.join(process.cwd(), 'logs', 'dead-letter-queue.jsonl');
    this.maxRetries = options.maxRetries || 3;
    this.baseRetryDelay = options.baseRetryDelay || 1000;
    this.maxRetryDelay = options.maxRetryDelay || 30000;
    this.channelTimeout = options.channelTimeout || 10000;
    
    this.metrics = {
      deliveries: new Map(),
      latencies: new Map(),
      successes: new Map(),
      failures: new Map()
    };
    
    this._ensureDeadLetterDirectory();
  }

  registerChannel(name, channelInstance) {
    if (!channelInstance || typeof channelInstance.send !== 'function') {
      throw new Error(`Channel ${name} must implement a send(alert, options) method`);
    }
    this.channels.set(name, channelInstance);
    this._initChannelMetrics(name);
  }

  _initChannelMetrics(channelName) {
    this.metrics.deliveries.set(channelName, 0);
    this.metrics.latencies.set(channelName, []);
    this.metrics.successes.set(channelName, 0);
    this.metrics.failures.set(channelName, 0);
  }

  async _ensureDeadLetterDirectory() {
    const dir = path.dirname(this.deadLetterQueuePath);
    try {
      await fs.mkdir(dir, { recursive: true });
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw error;
      }
    }
  }

  _filterChannelsByPreferences(requestedChannels, preferences) {
    if (!preferences || !preferences.channels) {
      return requestedChannels;
    }

    const enabledChannels = new Set(
      Object.entries(preferences.channels)
        .filter(([, enabled]) => enabled === true)
        .map(([channel]) => channel)
    );

    if (enabledChannels.size === 0) {
      return [];
    }

    return requestedChannels.filter(channel => enabledChannels.has(channel));
  }

  _generateDeliveryId() {
    const timestamp = Date.now().toString(36);
    const randomPart = Math.random().toString(36).substring(2, 10);
    return `dlv_${timestamp}_${randomPart}`;
  }

  async _recordDeliveryHistory(deliveryId, alert, channel, attempt, result) {
    if (!this.historyService) {
      return;
    }

    try {
      await this.historyService.record({
        deliveryId,
        alertId: alert.id || alert.alertId,
        alertType: alert.type,
        alertSeverity: alert.severity,
        channel,
        attempt,
        status: result.success ? 'success' : 'failed',
        error: result.error?.message || null,
        latencyMs: result.latencyMs,
        timestamp: new Date().toISOString(),
        metadata: {
          alertTitle: alert.title,
          alertMessage: alert.message
        }
      });
    } catch (error) {
      this.emit('historyError', { deliveryId, channel, error: error.message });
    }
  }

  async _writeToDeadLetterQueue(deliveryRecord) {
    const record = {
      ...deliveryRecord,
      failedAt: new Date().toISOString(),
      deliveryId: deliveryRecord.deliveryId
    };

    const line = JSON.stringify(record) + '\n';
    
    try {
      await fs.appendFile(this.deadLetterQueuePath, line, 'utf8');
      this.emit('deadLetterQueued', { deliveryId: record.deliveryId });
    } catch (error) {
      this.emit('deadLetterError', { deliveryId: record.deliveryId, error: error.message });
      throw error;
    }
  }

  async _deliverToChannel(channelName, channelInstance, alert, deliveryId, options = {}) {
    const startTime = Date.now();
    let lastError = null;
    let attempt = 0;

    while (attempt <= this.maxRetries) {
      attempt++;
      
      try {
        const timeoutPromise = new Promise((_, reject) => {
          setTimeout(() => reject(new Error(`Channel ${channelName} timeout after ${this.channelTimeout}ms`)), this.channelTimeout);
        });

        const sendPromise = channelInstance.send(alert, {
          ...options,
          deliveryId,
          attempt,
          maxRetries: this.maxRetries
        });

        const result = await Promise.race([sendPromise, timeoutPromise]);
        
        const latencyMs = Date.now() - startTime;
        
        this.metrics.deliveries.set(channelName, this.metrics.deliveries.get(channelName) + 1);
        this.metrics.successes.set(channelName, this.metrics.successes.get(channelName) + 1);
        this.metrics.latencies.get(channelName).push(latencyMs);

        await this._recordDeliveryHistory(deliveryId, alert, channelName, attempt, {
          success: true,
          latencyMs
        });

        this.emit('deliverySuccess', { deliveryId, channel: channelName, attempt, latencyMs });
        
        return { success: true, latencyMs, attempt, result };

      } catch (error) {
        lastError = error;
        const latencyMs = Date.now() - startTime;

        await this._recordDeliveryHistory(deliveryId, alert, channelName, attempt, {
          success: false,
          error,
          latencyMs
        });

        this.emit('deliveryAttemptFailed', { 
          deliveryId, 
          channel: channelName, 
          attempt, 
          error: error.message,
          willRetry: attempt <= this.maxRetries
        });

        if (attempt <= this.maxRetries) {
          const delay = Math.min(
            this.baseRetryDelay * Math.pow(2, attempt - 1) + Math.random() * 100,
            this.maxRetryDelay
          );
          
          await new Promise(resolve => setTimeout(resolve, delay));
        }
      }
    }

    const totalLatency = Date.now() - startTime;
    this.metrics.deliveries.set(channelName, this.metrics.deliveries.get(channelName) + 1);
    this.metrics.failures.set(channelName, this.metrics.failures.get(channelName) + 1);
    this.metrics.latencies.get(channelName).push(totalLatency);

    await this._writeToDeadLetterQueue({
      deliveryId,
      alertId: alert.id || alert.alertId,
      alertType: alert.type,
      alertSeverity: alert.severity,
      channel: channelName,
      attempts: attempt - 1,
      lastError: lastError?.message,
      totalLatencyMs: totalLatency,
      alert: {
        title: alert.title,
        message: alert.message,
        metadata: alert.metadata
      }
    });

    this.emit('deliveryFailed', { 
      deliveryId, 
      channel: channelName, 
      attempts: attempt - 1, 
      error: lastError?.message 
    });

    return { 
      success: false, 
      latencyMs: totalLatency, 
      attempt: attempt - 1, 
      error: lastError 
    };
  }

  async deliver(alert, requestedChannels, preferences = {}) {
    const deliveryId = this._generateDeliveryId();
    const filteredChannels = this._filterChannelsByPreferences(requestedChannels, preferences);
    
    if (filteredChannels.length === 0) {
      this.emit('noChannelsAvailable', { deliveryId, alertId: alert.id });
      return {
        deliveryId,
        success: false,
        reason: 'No channels available after preference filtering',
        results: {}
      };
    }

    const availableChannels = filteredChannels.filter(name => this.channels.has(name));
    const missingChannels = filteredChannels.filter(name => !this.channels.has(name));

    if (missingChannels.length > 0) {
      this.emit('channelsNotRegistered', { deliveryId, missingChannels });
    }

    if (availableChannels.length === 0) {
      return {
        deliveryId,
        success: false,
        reason: 'No registered channels available',
        results: {}
      };
    }

    this.emit('deliveryStarted', { deliveryId, alertId: alert.id, channels: availableChannels });

    const deliveryPromises = availableChannels.map(channelName => {
      const channelInstance = this.channels.get(channelName);
      return this._deliverToChannel(channelName, channelInstance, alert, deliveryId, preferences.options);
    });

    const results = await Promise.allSettled(deliveryPromises);
    
    const channelResults = {};
    let hasSuccess = false;
    
    availableChannels.forEach((channelName, index) => {
      const result = results[index];
      if (result.status === 'fulfilled') {
        channelResults[channelName] = result.value;
        if (result.value.success) {
          hasSuccess = true;
        }
      } else {
        channelResults[channelName] = {
          success: false,
          error: result.reason,
          latencyMs: 0
        };
      }
    });

    const summary = {
      deliveryId,
      alertId: alert.id || alert.alertId,
      success: hasSuccess,
      channels: channelResults,
      timestamp: new Date().toISOString()
    };

    this.emit('deliveryCompleted', summary);
    
    return summary;
  }

  getMetrics() {
    const channelMetrics = {};
    
    for (const [channelName, deliveries] of this.metrics.deliveries) {
      const successes = this.metrics.successes.get(channelName) || 0;
      const failures = this.metrics.failures.get(channelName) || 0;
      const latencies = this.metrics.latencies.get(channelName) || [];
      
      const sortedLatencies = [...latencies].sort((a, b) => a - b);
      
      channelMetrics[channelName] = {
        totalDeliveries: deliveries,
        successes,
        failures,
        successRate: deliveries > 0 ? (successes / deliveries) : 0,
        latency: {
          p50: this._percentile(sortedLatencies, 50),
          p95: this._percentile(sortedLatencies, 95),
          p99: this._percentile(sortedLatencies, 99),
          avg: sortedLatencies.length > 0 
            ? sortedLatencies.reduce((a, b) => a + b, 0) / sortedLatencies.length 
            : 0,
          min: sortedLatencies[0] || 0,
          max: sortedLatencies[sortedLatencies.length - 1] || 0
        }
      };
    }

    const totalDeliveries = Array.from(this.metrics.deliveries.values()).reduce((a, b) => a + b, 0);
    const totalSuccesses = Array.from(this.metrics.successes.values()).reduce((a, b) => a + b, 0);
    
    return {
      overall: {
        totalDeliveries,
        totalSuccesses,
        totalFailures: totalDeliveries - totalSuccesses,
        successRate: totalDeliveries > 0 ? (totalSuccesses / totalDeliveries) : 0
      },
      byChannel: channelMetrics,
      timestamp: new Date().toISOString()
    };
  }

  _percentile(sortedArray, percentile) {
    if (sortedArray.length === 0) return 0;
    const index = Math.ceil(percentile / 100 * sortedArray.length) - 1;
    return sortedArray[Math.max(0, index)];
  }

  async getDeadLetterQueue(limit = 100) {
    try {
      const content = await fs.readFile(this.deadLetterQueuePath, 'utf8');
      const lines = content.trim().split('\n').filter(Boolean);
      return lines
        .slice(-limit)
        .map(line => JSON.parse(line))
        .reverse();
    } catch (error) {
      if (error.code === 'ENOENT') {
        return [];
      }
      throw error;
    }
  }

  async retryDeadLetter(deliveryId, channels = null) {
    const dlq = await this.getDeadLetterQueue(1000);
    const record = dlq.find(r => r.deliveryId === deliveryId);
    
    if (!record) {
      throw new Error(`Delivery ${deliveryId} not found in dead letter queue`);
    }

    const targetChannels = channels || [record.channel];
    const alert = {
      id: record.alertId,
      type: record.alertType,
      severity: record.alertSeverity,
      title: record.alert?.title,
      message: record.alert?.message,
      metadata: record.alert?.metadata
    };

    return this.deliver(alert, targetChannels, {});
  }

  resetMetrics() {
    for (const channelName of this.metrics.deliveries.keys()) {
      this._initChannelMetrics(channelName);
    }
    this.emit('metricsReset');
  }
}

module.exports = NotificationDeliveryManager;