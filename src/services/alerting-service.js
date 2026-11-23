const EventEmitter = require('events');
const axios = require('axios');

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
    
    this.emit('stopped');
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
    const alert = this.activeAlerts.get(alertKey);
    
    if (!alert) {
      return;
    }
    
    const now = Date.now();
    alert.resolvedAt = now;
    alert.resolved = true;
    
    this.activeAlerts.delete(alertKey);
    this.addToHistory({ ...alert, resolved: true });
    
    await this.sendNotifications(alert, 'resolved');
    
    this.emit('alertResolved', alert);
  }

  async sendNotifications(alert, eventType) {
    const payload = this.buildNotificationPayload(alert, eventType);
    
    for (const channel of this.channels) {
      if (!channel.enabled) {
        continue;
      }
      
      try {
        await this.sendNotification(channel, payload);
      } catch (err) {
        this.emit('error', new Error(`Notification failed for channel ${channel.name}: ${err.message}`));
      }
    }
  }

  buildNotificationPayload(alert, eventType) {
    return {
      alertId: alert.id,
      ruleName: alert.ruleName,
      severity: alert.severity,
      message: alert.message,
      eventType,
      metricPath: alert.metricPath,
      metricValue: alert.metricValue,
      threshold: alert.threshold,
      condition: alert.condition,
      firedAt: new Date(alert.firedAt).toISOString(),
      resolvedAt: alert.resolvedAt ? new Date(alert.resolvedAt).toISOString() : null,
      fireCount: alert.fireCount,
      acknowledged: alert.acknowledged,
      timestamp: new Date().toISOString()
    };
  }

  async sendNotification(channel, payload) {
    switch (channel.type) {
      case 'webhook':
        return this.sendWebhookNotification(channel, payload);
      case 'email':
        return this.sendEmailNotification(channel, payload);
      case 'slack':
        return this.sendSlackNotification(channel, payload);
      default:
        throw new Error(`Unknown channel type: ${channel.type}`);
    }
  }

  async sendWebhookNotification(channel, payload) {
    const config = channel.config || {};
    const url = config.url;
    const method = config.method || 'POST';
    const headers = config.headers || { 'Content-Type': 'application/json' };
    const timeout = config.timeout || 10000;
    
    if (!url) {
      throw new Error('Webhook URL is required');
    }
    
    await axios({
      method,
      url,
      data: payload,
      headers,
      timeout,
      validateStatus: (status) => status >= 200 && status < 300
    });
  }

  async sendEmailNotification(channel, payload) {
    const config = channel.config || {};
    
    const emailPayload = {
      to: config.to,
      from: config.from || 'alerting@system.local',
      subject: config.subjectTemplate 
        ? this.renderTemplate(config.subjectTemplate, payload)
        : `[${payload.severity.toUpperCase()}] ${payload.ruleName} - ${payload.eventType}`,
      html: config.htmlTemplate
        ? this.renderTemplate(config.htmlTemplate, payload)
        : this.generateDefaultEmailHtml(payload),
      text: config.textTemplate
        ? this.renderTemplate(config.textTemplate, payload)
        : this.generateDefaultEmailText(payload)
    };
    
    if (!emailPayload.to) {
      throw new Error('Email recipient (to) is required');
    }
    
    this.emit('emailQueued', emailPayload);
    
    return { queued: true, payload: emailPayload };
  }

  async sendSlackNotification(channel, payload) {
    const config = channel.config || {};
    const webhookUrl = config.webhookUrl;
    
    if (!webhookUrl) {
      throw new Error('Slack webhook URL is required');
    }
    
    const colorMap = {
      critical: '#FF0000',
      warning: '#FFA500',
      info: '#0000FF'
    };
    
    const slackPayload = {
      username: config.username || 'Alerting Bot',
      icon_emoji: config.iconEmoji || ':warning:',
      channel: config.channel,
      attachments: [{
        color: colorMap[payload.severity] || '#808080',
        title: `${payload.ruleName} - ${payload.eventType.toUpperCase()}`,
        text: payload.message,
        fields: [
          { title: 'Severity', value: payload.severity, short: true },
          { title: 'Metric', value: payload.metricPath, short: true },
          { title: 'Value', value: String(payload.metricValue), short: true },
          { title: 'Threshold', value: String(payload.threshold), short: true },
          { title: 'Condition', value: payload.condition, short: true },
          { title: 'Fired At', value: payload.firedAt, short: true }
        ],
        footer: 'Stream Health Alerting',
        ts: Math.floor(Date.now() / 1000)
      }]
    };
    
    await axios.post(webhookUrl, slackPayload, {
      headers: { 'Content-Type': 'application/json' },
      timeout: config.timeout || 10000
    });
  }

  renderTemplate(template, data) {
    return template.replace(/\{\{(\w+)\}\}/g, (match, key) => {
      return data[key] !== undefined ? String(data[key]) : match;
    });
  }

  generateDefaultEmailHtml(payload) {
    return `
      <html>
        <body>
          <h2>Alert ${payload.eventType === 'fired' ? 'Triggered' : 'Resolved'}</h2>
          <p><strong>Rule:</strong> ${payload.ruleName}</p>
          <p><strong>Severity:</strong> ${payload.severity}</p>
          <p><strong>Message:</strong> ${payload.message}</p>
          <p><strong>Metric:</strong> ${payload.metricPath}</p>
          <p><strong>Value:</strong> ${payload.metricValue}</p>
          <p><strong>Threshold:</strong> ${payload.threshold} (${payload.condition})</p>
          <p><strong>Time:</strong> ${new Date().toISOString()}</p>
        </body>
      </html>
    `;
  }

  generateDefaultEmailText(payload) {
    return `
Alert ${payload.eventType === 'fired' ? 'Triggered' : 'Resolved'}

Rule: ${payload.ruleName}
Severity: ${payload.severity}
Message: ${payload.message}
Metric: ${payload.metricPath}
Value: ${payload.metricValue}
Threshold: ${payload.threshold} (${payload.condition})
Time: ${new Date().toISOString()}
    `.trim();
  }

  addToHistory(alert) {
    this.alertHistory.unshift(alert);
    
    if (this.alertHistory.length > this.maxHistorySize) {
      this.alertHistory = this.alertHistory.slice(0, this.maxHistorySize);
    }
  }

  getActiveAlerts() {
    return Array.from(this.activeAlerts.values()).map(alert => ({
      ...alert,
      duration: Date.now() - alert.firedAt
    }));
  }

  getAlertHistory(limit = 100) {
    return this.alertHistory.slice(0, limit);
  }

  acknowledgeAlert(ruleName, acknowledgedBy) {
    const alert = this.activeAlerts.get(ruleName);
    
    if (!alert) {
      return false;
    }
    
    if (this.acknowledgedAlerts.has(alert.id)) {
      return false;
    }
    
    alert.acknowledged = true;
    alert.acknowledgedBy = acknowledgedBy;
    alert.acknowledgedAt = Date.now();
    this.acknowledgedAlerts.add(alert.id);
    
    this.emit('alertAcknowledged', alert);
    
    return true;
  }

  getAcknowledgedAlerts() {
    return Array.from(this.activeAlerts.values())
      .filter(alert => alert.acknowledged)
      .map(alert => ({
        ...alert,
        duration: Date.now() - alert.firedAt
      }));
  }

  addRule(rule) {
    if (!rule.id) {
      rule.id = `rule-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    }
    
    if (!rule.name) {
      throw new Error('Rule name is required');
    }
    
    if (!rule.metricPath) {
      throw new Error('Rule metricPath is required');
    }
    
    if (!rule.condition || !['gt', 'gte', 'lt', 'lte', 'eq', 'neq'].includes(rule.condition)) {
      throw new Error('Valid rule condition is required (gt, gte, lt, lte, eq, neq)');
    }
    
    if (rule.threshold === undefined) {
      throw new Error('Rule threshold is required');
    }
    
    this.rules.push(rule);
    this.emit('ruleAdded', rule);
    
    return rule;
  }

  removeRule(ruleId) {
    const index = this.rules.findIndex(r => r.id === ruleId);
    
    if (index === -1) {
      return false;
    }
    
    const rule = this.rules.splice(index, 1)[0];
    this.emit('ruleRemoved', rule);
    
    return true;
  }

  addChannel(channel) {
    if (!channel.id) {
      channel.id = `channel-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    }
    
    if (!channel.name) {
      throw new Error('Channel name is required');
    }
    
    if (!channel.type || !['webhook', 'email', 'slack'].includes(channel.type)) {
      throw new Error('Valid channel type is required (webhook, email, slack)');
    }
    
    channel.enabled = channel.enabled !== false;
    this.channels.push(channel);
    this.emit('channelAdded', channel);
    
    return channel;
  }

  removeChannel(channelId) {
    const index = this.channels.findIndex(c => c.id === channelId);
    
    if (index === -1) {
      return false;
    }
    
    const channel = this.channels.splice(index, 1)[0];
    this.emit('channelRemoved', channel);
    
    return true;
  }

  updateChannel(channelId, updates) {
    const channel = this.channels.find(c => c.id === channelId);
    
    if (!channel) {
      return false;
    }
    
    Object.assign(channel, updates);
    this.emit('channelUpdated', channel);
    
    return true;
  }

  getRules() {
    return [...this.rules];
  }

  getChannels() {
    return [...this.channels];
  }

  getStatus() {
    return {
      isRunning: this.isRunning,
      evaluationIntervalMs: this.evaluationIntervalMs,
      activeAlertsCount: this.activeAlerts.size,
      acknowledgedAlertsCount: this.acknowledgedAlerts.size,
      historySize: this.alertHistory.length,
      rulesCount: this.rules.length,
      channelsCount: this.channels.length,
      enabledChannelsCount: this.channels.filter(c => c.enabled).length
    };
  }
}

const defaultAlertingService = new AlertingService();

module.exports = AlertingService;
module.exports.default = defaultAlertingService;