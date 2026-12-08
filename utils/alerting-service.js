const EventEmitter = require('events');
const axios = require('axios');
const EmailNotificationChannel = require('../src/services/email-notification-channel');

class AlertingService extends EventEmitter {
  constructor(options = {}) {
    super();
    
    this.metricsAggregator = options.metricsAggregator;
    this.rules = options.rules || [];
    this.channels = options.channels || [];
    this.evaluationIntervalMs = options.evaluationIntervalMs || 30000;
    
    this.evaluationTimer = null;
    this.activeAlerts = new Map();
    this.alertHistory = [];
    this.maxHistorySize = options.maxHistorySize || 1000;
    this.isRunning = false;
    
    this.acknowledgedAlerts = new Set();
    
    this.webhookChannel = null;
    this.slackChannel = null;
    this.emailChannel = null;
    
    this.channelMetrics = {
      webhook: { sent: 0, failed: 0, lastError: null, lastSentAt: null },
      slack: { sent: 0, failed: 0, lastError: null, lastSentAt: null },
      email: { sent: 0, failed: 0, lastError: null, lastSentAt: null }
    };
  }

  start() {
    if (this.isRunning) {
      return;
    }
    
    if (!this.metricsAggregator) {
      throw new Error('MetricsAggregatorService instance is required');
    }
    
    this.isRunning = true;
    this.evaluationTimer = setInterval(() => {
      this.evaluateRules().catch(err => {
        this.emit('error', err);
      });
    }, this.evaluationIntervalMs);
    
    this.emit('started');
  }

  stop() {
    if (!this.isRunning) {
      return;
    }
    
    this.isRunning = false;
    
    if (this.evaluationTimer) {
      clearInterval(this.evaluationTimer);
      this.evaluationTimer = null;
    }
    
    if (this.emailChannel) {
      this.emailChannel.removeAllListeners();
    }
    
    this.emit('stopped');
  }

  registerWebhookChannel(config) {
    if (!config || !config.url) {
      throw new Error('Webhook channel requires a valid URL configuration');
    }
    
    this.webhookChannel = {
      type: 'webhook',
      config,
      send: async (alert, template) => {
        const payload = this.renderTemplate(template || config.template, alert);
        await axios.post(config.url, payload, {
          headers: config.headers || { 'Content-Type': 'application/json' },
          timeout: config.timeout || 10000
        });
      }
    };
    
    this.setupChannelListeners('webhook', this.webhookChannel);
    this.emit('channelRegistered', { type: 'webhook', config });
  }

  registerSlackChannel(config) {
    if (!config || !config.webhookUrl) {
      throw new Error('Slack channel requires a valid webhookUrl configuration');
    }
    
    this.slackChannel = {
      type: 'slack',
      config,
      send: async (alert, template) => {
        const payload = this.renderSlackTemplate(template || config.template, alert);
        await axios.post(config.webhookUrl, payload, {
          timeout: config.timeout || 10000
        });
      }
    };
    
    this.setupChannelListeners('slack', this.slackChannel);
    this.emit('channelRegistered', { type: 'slack', config });
  }

  registerEmailChannel(config) {
    if (!config) {
      throw new Error('Email channel requires a configuration object');
    }
    
    const requiredFields = ['smtpHost', 'smtpPort', 'fromAddress', 'toAddresses'];
    for (const field of requiredFields) {
      if (!config[field]) {
        throw new Error(`Email channel requires ${field} in configuration`);
      }
    }
    
    if (!Array.isArray(config.toAddresses) || config.toAddresses.length === 0) {
      throw new Error('Email channel requires at least one recipient in toAddresses');
    }
    
    this.emailChannel = new EmailNotificationChannel(config);
    
    this.setupChannelListeners('email', this.emailChannel);
    
    this.emailChannel.on('sent', (result) => {
      this.channelMetrics.email.sent++;
      this.channelMetrics.email.lastSentAt = Date.now();
      this.emit('emailSent', { alertId: result.alertId, messageId: result.messageId });
    });
    
    this.emailChannel.on('failed', (error) => {
      this.channelMetrics.email.failed++;
      this.channelMetrics.email.lastError = error.message;
      this.emit('emailFailed', { alertId: error.alertId, error: error.message });
    });
    
    this.emailChannel.on('rateLimited', (info) => {
      this.emit('emailRateLimited', info);
    });
    
    this.emit('channelRegistered', { type: 'email', config: this.sanitizeEmailConfig(config) });
  }

  sanitizeEmailConfig(config) {
    const { smtpPass, apiKey, ...safeConfig } = config;
    return {
      ...safeConfig,
      smtpPass: smtpPass ? '***' : undefined,
      apiKey: apiKey ? '***' : undefined
    };
  }

  setupChannelListeners(channelType, channel) {
    if (channel.on) {
      channel.on('sent', () => {
        this.channelMetrics[channelType].sent++;
        this.channelMetrics[channelType].lastSentAt = Date.now();
      });
      
      channel.on('failed', (error) => {
        this.channelMetrics[channelType].failed++;
        this.channelMetrics[channelType].lastError = error?.message || 'Unknown error';
      });
    }
  }

  async evaluateRules() {
    if (!this.metricsAggregator) {
      return;
    }
    
    const snapshot = this.metricsAggregator.getMetricsSnapshot();
    
    for (const rule of this.rules) {
      try {
        const metricValue = this.extractMetricValue(snapshot, rule);
        const shouldFire = this.evaluateCondition(metricValue, rule.condition, rule.threshold);
        
        if (shouldFire) {
          await this.fireAlert(rule, metricValue, snapshot);
        } else {
          await this.resolveAlert(rule);
        }
      } catch (err) {
        this.emit('error', new Error(`Rule evaluation failed for ${rule.name}: ${err.message}`));
      }
    }
  }

  extractMetricValue(snapshot, rule) {
    const path = rule.metricPath.split('.');
    let value = snapshot;
    
    for (const key of path) {
      if (value === undefined || value === null) {
        return undefined;
      }
      value = value[key];
    }
    
    return value;
  }

  evaluateCondition(value, condition, threshold) {
    if (value === undefined || value === null) {
      return false;
    }
    
    const numValue = typeof value === 'number' ? value : parseFloat(value);
    if (isNaN(numValue)) {
      return false;
    }
    
    switch (condition) {
      case 'gt':
        return numValue > threshold;
      case 'gte':
        return numValue >= threshold;
      case 'lt':
        return numValue < threshold;
      case 'lte':
        return numValue <= threshold;
      case 'eq':
        return numValue === threshold;
      case 'neq':
        return numValue !== threshold;
      default:
        return false;
    }
  }

  async fireAlert(rule, metricValue, snapshot) {
    const alertKey = rule.name;
    const now = Date.now();
    
    if (this.activeAlerts.has(alertKey)) {
      const existingAlert = this.activeAlerts.get(alertKey);
      existingAlert.lastFiredAt = now;
      existingAlert.metricValue = metricValue;
      existingAlert.snapshot = snapshot;
      existingAlert.fireCount += 1;
      return;
    }
    
    const alert = {
      id: `${alertKey}-${now}`,
      ruleName: rule.name,
      ruleId: rule.id,
      severity: rule.severity || 'warning',
      message: rule.message || `Alert triggered: ${rule.name}`,
      metricPath: rule.metricPath,
      metricValue,
      threshold: rule.threshold,
      condition: rule.condition,
      snapshot,
      firedAt: now,
      lastFiredAt: now,
      fireCount: 1,
      acknowledged: false,
      acknowledgedBy: null,
      acknowledgedAt: null,
      resolvedAt: null
    };
    
    this.activeAlerts.set(alertKey, alert);
    this.addToHistory(alert);
    
    await this.sendNotifications(alert, 'fired');
    
    this.emit('alertFired', alert);
  }

  async resolveAlert(rule) {
    const alertKey = rule.name;
    
    if (!this.activeAlerts.has(alertKey)) {
      return;
    }
    
    const alert = this.activeAlerts.get(alertKey);
    alert.resolvedAt = Date.now();
    alert.resolved = true;
    
    this.activeAlerts.delete(alertKey);
    this.addToHistory({ ...alert, resolved: true });
    
    await this.sendNotifications(alert, 'resolved');
    
    this.emit('alertResolved', alert);
  }

  async sendNotifications(alert, eventType) {
    const channels = this.getActiveChannels();
    
    for (const channel of channels) {
      try {
        const template = this.getChannelTemplate(channel.type, alert, eventType);
        await channel.send(alert, template);
      } catch (err) {
        this.emit('notificationError', {
          channel: channel.type,
          alertId: alert.id,
          error: err.message
        });
      }
    }
  }

  getActiveChannels() {
    const channels = [];
    
    if (this.webhookChannel) {
      channels.push(this.webhookChannel);
    }
    
    if (this.slackChannel) {
      channels.push(this.slackChannel);
    }
    
    if (this.emailChannel) {
      channels.push(this.emailChannel);
    }
    
    return channels;
  }

  getChannelTemplate(channelType, alert, eventType) {
    const baseTemplate = {
      alertId: alert.id,
      ruleName: alert.ruleName,
      severity: alert.severity,
      message: alert.message,
      metricPath: alert.metricPath,
      metricValue: alert.metricValue,
      threshold: alert.threshold,
      condition: alert.condition,
      firedAt: new Date(alert.firedAt).toISOString(),
      eventType
    };
    
    switch (channelType) {
      case 'webhook':
        return {
          ...baseTemplate,
          snapshot: alert.snapshot,
          fireCount: alert.fireCount
        };
      case 'slack':
        return {
          ...baseTemplate,
          color: this.getSeverityColor(alert.severity),
          fields: this.buildSlackFields(alert)
        };
      case 'email':
        return {
          ...baseTemplate,
          subject: this.buildEmailSubject(alert, eventType),
          htmlBody: this.buildEmailHtmlBody(alert, eventType),
          textBody: this.buildEmailTextBody(alert, eventType)
        };
      default:
        return baseTemplate;
    }
  }

  getSeverityColor(severity) {
    const colors = {
      critical: '#FF0000',
      error: '#FF4444',
      warning: '#FFA500',
      info: '#0099FF',
      debug: '#808080'
    };
    return colors[severity] || '#808080';
  }

  buildSlackFields(alert) {
    return [
      { title: 'Metric', value: alert.metricPath, short: true },
      { title: 'Value', value: String(alert.metricValue), short: true },
      { title: 'Threshold', value: String(alert.threshold), short: true },
      { title: 'Condition', value: alert.condition, short: true },
      { title: 'Severity', value: alert.severity.toUpperCase(), short: true },
      { title: 'Fired At', value: new Date(alert.firedAt).toISOString(), short: true }
    ];
  }

  buildEmailSubject(alert, eventType) {
    const prefix = eventType === 'fired' ? '🚨 ALERT' : '✅ RESOLVED';
    return `[${alert.severity.toUpperCase()}] ${prefix}: ${alert.ruleName}`;
  }

  buildEmailHtmlBody(alert, eventType) {
    const statusColor = eventType === 'fired' ? '#dc3545' : '#28a745';
    const statusText = eventType === 'fired' ? 'FIRING' : 'RESOLVED';
    
    return `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; }
          .container { max-width: 600px; margin: 0 auto; padding: 20px; }
          .header { background: ${statusColor}; color: white; padding: 20px; border-radius: 8px 8px 0 0; }
          .content { background: #f8f9fa; padding: 20px; border: 1px solid #dee2e6; }
          .footer { background: #e9ecef; padding: 15px; border-radius: 0 0 8px 8px; font-size: 12px; color: #6c757d; }
          .metric-row { display: flex; justify-content: space-between; padding: 10px 0; border-bottom: 1px solid #dee2e6; }
          .metric-label { font-weight: 600; color: #495057; }
          .metric-value { font-family: monospace; background: #fff; padding: 2px 8px; border-radius: 4px; }
          .severity-badge { display: inline-block; padding: 4px 12px; border-radius: 20px; font-size: 12px; font-weight: 600; text-transform: uppercase; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1 style="margin: 0;">${statusText}: ${alert.ruleName}</h1>
            <span class="severity-badge" style="background: ${this.getSeverityColor(alert.severity)}; color: white;">${alert.severity}</span>
          </div>
          <div class="content">
            <p><strong>Message:</strong> ${alert.message}</p>
            <div class="metric-row">
              <span class="metric-label">Metric Path</span>
              <span class="metric-value">${alert.metricPath}</span>
            </div>
            <div class="metric-row">
              <span class="metric-label">Current Value</span>
              <span class="metric-value">${alert.metricValue}</span>
            </div>
            <div class="metric-row">
              <span class="metric-label">Threshold</span>
              <span class="metric-value">${alert.threshold}</span>
            </div>
            <div class="metric-row">
              <span class="metric-label">Condition</span>
              <span class="metric-value">${alert.condition}</span>
            </div>
            <div class="metric-row">
              <span class="metric-label">Fired At</span>
              <span class="metric-value">${new Date(alert.firedAt).toISOString()}</span>
            </div>
            ${alert.fireCount > 1 ? `
            <div class="metric-row">
              <span class="metric-label">Fire Count</span>
              <span class="metric-value">${alert.fireCount}</span>
            </div>
            ` : ''}
          </div>
          <div class="footer">
            Alert ID: ${alert.id} | Rule ID: ${alert.ruleId || 'N/A'}
          </div>
        </div>
      </body>
      </html>
    `;
  }

  buildEmailTextBody(alert, eventType) {
    const statusText = eventType === 'fired' ? 'FIRING' : 'RESOLVED';
    
    return `
${statusText}: ${alert.ruleName}
Severity: ${alert.severity.toUpperCase()}

Message: ${alert.message}

Metric Path: ${alert.metricPath}
Current Value: ${alert.metricValue}
Threshold: ${alert.threshold}
Condition: ${alert.condition}
Fired At: ${new Date(alert.firedAt).toISOString()}
${alert.fireCount > 1 ? `Fire Count: ${alert.fireCount}` : ''}

Alert ID: ${