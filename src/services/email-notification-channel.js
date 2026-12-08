const EventEmitter = require('events');
const nodemailer = require('nodemailer');

/**
 * @typedef {Object} EmailChannelConfig
 * @property {string} host - SMTP server hostname
 * @property {number} port - SMTP server port
 * @property {boolean} secure - Use TLS/SSL
 * @property {Object} auth - Authentication credentials
 * @property {string} auth.user - SMTP username
 * @property {string} auth.pass - SMTP password
 * @property {string} from - Default sender address
 * @property {number} [maxRetries=3] - Maximum retry attempts
 * @property {number} [retryBaseDelay=1000] - Base delay for exponential backoff (ms)
 * @property {number} [connectionTimeout=10000] - Connection timeout (ms)
 * @property {number} [socketTimeout=10000] - Socket timeout (ms)
 * @property {boolean} [verifyConnection=true] - Verify connection on startup
 */

/**
 * @typedef {Object} AlertPayload
 * @property {string} alertId - Unique alert identifier
 * @property {string} severity - Alert severity (critical, warning, info)
 * @property {string} title - Alert title
 * @property {string} message - Alert message
 * @property {Object} metadata - Additional alert metadata
 * @property {Date} timestamp - Alert timestamp
 * @property {string} [source] - Alert source system
 */

/**
 * @typedef {Object} EmailTemplate
 * @property {string} subject - Email subject template
 * @property {string} html - HTML body template
 * @property {string} [text] - Plain text body template
 */

/**
 * @typedef {Object} EmailDeliveryResult
 * @property {boolean} success - Whether delivery succeeded
 * @property {string} messageId - Nodemailer message ID
 * @property {number} attempts - Number of delivery attempts
 * @property {number} latencyMs - Total delivery latency
 * @property {Error} [error] - Error if delivery failed
 */

const DEFAULT_CONFIG = {
  maxRetries: 3,
  retryBaseDelay: 1000,
  connectionTimeout: 10000,
  socketTimeout: 10000,
  verifyConnection: true,
};

class EmailNotificationChannel extends EventEmitter {
  /**
   * @param {EmailChannelConfig} config
   */
  constructor(config) {
    super();
    
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.transporter = null;
    this.initialized = false;
    
    // Metrics
    this.sentCount = 0;
    this.failedCount = 0;
    this.lastError = null;
    this.totalLatencyMs = 0;
    
    // Validate required config
    this._validateConfig();
  }

  _validateConfig() {
    const required = ['host', 'port', 'auth', 'from'];
    for (const field of required) {
      if (!this.config[field]) {
        throw new Error(`EmailNotificationChannel: missing required config field: ${field}`);
      }
    }
    if (!this.config.auth.user || !this.config.auth.pass) {
      throw new Error('EmailNotificationChannel: auth.user and auth.pass are required');
    }
  }

  /**
   * Initialize the SMTP transporter and verify connection
   * @returns {Promise<void>}
   */
  async initialize() {
    if (this.initialized) {
      return;
    }

    this.transporter = nodemailer.createTransport({
      host: this.config.host,
      port: this.config.port,
      secure: this.config.secure,
      auth: this.config.auth,
      connectionTimeout: this.config.connectionTimeout,
      socketTimeout: this.config.socketTimeout,
      pool: true,
      maxConnections: 5,
      rateDelta: 1000,
      rateLimit: 10,
    });

    // Handle transporter errors
    this.transporter.on('error', (error) => {
      this.lastError = error;
      this.emit('error', error);
    });

    if (this.config.verifyConnection) {
      try {
        await this.transporter.verify();
        this.emit('connected', { host: this.config.host, port: this.config.port });
      } catch (error) {
        this.lastError = error;
        this.emit('connection:failed', error);
        throw new Error(`SMTP connection verification failed: ${error.message}`);
      }
    }

    this.initialized = true;
    this.emit('initialized');
  }

  /**
   * Render template with variable substitution
   * @param {string} template - Template string with {{variable}} placeholders
   * @param {Object} data - Data object for substitution
   * @returns {string} Rendered template
   */
  _renderTemplate(template, data) {
    if (!template) return '';
    
    return template.replace(/\{\{(\w+(?:\.\w+)*)\}\}/g, (match, path) => {
      const value = path.split('.').reduce((obj, key) => obj?.[key], data);
      return value !== undefined && value !== null ? String(value) : match;
    });
  }

  /**
   * Build email data from alert payload and template
   * @param {AlertPayload} alertPayload
   * @param {EmailTemplate} template
   * @returns {Object} Nodemailer mail options
   */
  _buildMailOptions(alertPayload, template) {
    const templateData = {
      alertId: alertPayload.alertId,
      severity: alertPayload.severity,
      title: alertPayload.title,
      message: alertPayload.message,
      timestamp: alertPayload.timestamp.toISOString(),
      source: alertPayload.source || 'unknown',
      ...alertPayload.metadata,
    };

    const subject = this._renderTemplate(template.subject, templateData);
    const html = this._renderTemplate(template.html, templateData);
    const text = template.text ? this._renderTemplate(template.text, templateData) : undefined;

    return {
      from: this.config.from,
      subject,
      html,
      text,
      headers: {
        'X-Alert-ID': alertPayload.alertId,
        'X-Alert-Severity': alertPayload.severity,
        'X-Alert-Source': alertPayload.source || 'unknown',
      },
    };
  }

  /**
   * Calculate exponential backoff delay
   * @param {number} attempt - Current attempt number (0-indexed)
   * @returns {number} Delay in milliseconds
   */
  _calculateBackoff(attempt) {
    const baseDelay = this.config.retryBaseDelay;
    const maxDelay = 30000; // Cap at 30 seconds
    const delay = Math.min(baseDelay * Math.pow(2, attempt), maxDelay);
    // Add jitter (±10%)
    return delay + Math.random() * delay * 0.2 - delay * 0.1;
  }

  /**
   * Send email with retry logic
   * @param {AlertPayload} alertPayload
   * @param {EmailTemplate} template
   * @returns {Promise<EmailDeliveryResult>}
   */
  async send(alertPayload, template) {
    if (!this.initialized) {
      await this.initialize();
    }

    if (!this.transporter) {
      throw new Error('EmailNotificationChannel: transporter not initialized');
    }

    const startTime = Date.now();
    let lastError = null;
    const maxAttempts = this.config.maxRetries;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const mailOptions = this._buildMailOptions(alertPayload, template);
        const info = await this.transporter.sendMail(mailOptions);
        
        const latencyMs = Date.now() - startTime;
        this.sentCount++;
        this.totalLatencyMs += latencyMs;
        this.lastError = null;

        const result = {
          success: true,
          messageId: info.messageId,
          attempts: attempt + 1,
          latencyMs,
        };

        this.emit('delivery:success', {
          alertId: alertPayload.alertId,
          messageId: info.messageId,
          attempts: attempt + 1,
          latencyMs,
        });

        return result;
      } catch (error) {
        lastError = error;
        this.lastError = error;

        // Don't retry on certain fatal errors
        if (this._isFatalError(error)) {
          break;
        }

        // If not the last attempt, wait before retrying
        if (attempt < maxAttempts - 1) {
          const delay = this._calculateBackoff(attempt);
          this.emit('delivery:retry', {
            alertId: alertPayload.alertId,
            attempt: attempt + 1,
            maxAttempts,
            delay,
            error: error.message,
          });
          await this._sleep(delay);
        }
      }
    }

    // All attempts failed
    const latencyMs = Date.now() - startTime;
    this.failedCount++;

    const result = {
      success: false,
      messageId: null,
      attempts: maxAttempts,
      latencyMs,
      error: lastError,
    };

    this.emit('delivery:failed', {
      alertId: alertPayload.alertId,
      attempts: maxAttempts,
      latencyMs,
      error: lastError?.message,
    });

    return result;
  }

  /**
   * Check if error is fatal and should not be retried
   * @param {Error} error
   * @returns {boolean}
   */
  _isFatalError(error) {
    const fatalCodes = ['EAUTH', 'EENVELOPE', 'EMESSAGE'];
    return fatalCodes.some(code => error.code === code) || 
           error.message.includes('Invalid login') ||
           error.message.includes('Authentication failed');
  }

  /**
   * Sleep utility
   * @param {number} ms
   * @returns {Promise<void>}
   */
  _sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Get current metrics
   * @returns {Object}
   */
  getMetrics() {
    return {
      sentCount: this.sentCount,
      failedCount: this.failedCount,
      lastError: this.lastError?.message || null,
      averageLatencyMs: this.sentCount > 0 ? Math.round(this.totalLatencyMs / this.sentCount) : 0,
      successRate: this.sentCount + this.failedCount > 0 
        ? (this.sentCount / (this.sentCount + this.failedCount) * 100).toFixed(2) + '%'
        : '0%',
    };
  }

  /**
   * Reset metrics counters
   */
  resetMetrics() {
    this.sentCount = 0;
    this.failedCount = 0;
    this.lastError = null;
    this.totalLatencyMs = 0;
  }

  /**
   * Close the transporter and cleanup
   * @returns {Promise<void>}
   */
  async close() {
    if (this.transporter) {
      this.transporter.close();
      this.transporter = null;
      this.initialized = false;
      this.emit('closed');
    }
  }

  /**
   * Health check - verify SMTP connection
   * @returns {Promise<boolean>}
   */
  async healthCheck() {
    if (!this.initialized || !this.transporter) {
      return false;
    }
    try {
      await this.transporter.verify();
      return true;
    } catch {
      return false;
    }
  }
}

module.exports = EmailNotificationChannel;