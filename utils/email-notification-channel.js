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

/**
 * @typedef {Object} EmailMessagePayload
 * @property {string|string[]} to - Recipient email address(es)
 * @property {string} subject - Email subject
 * @property {string} [text] - Plain text body
 * @property {string} [html] - HTML body
 * @property {string} [templateId] - Template identifier
 * @property {Object} [templateData] - Data for template rendering
 * @property {string} [from] - Override sender address
 * @property {string[]} [cc] - CC recipients
 * @property {string[]} [bcc] - BCC recipients
 * @property {Object} [headers] - Custom headers
 */

const DEFAULT_CONFIG = {
  maxRetries: 3,
  retryBaseDelay: 1000,
  connectionTimeout: 10000,
  socketTimeout: 10000,
  verifyConnection: true,
};

const DEFAULT_TEMPLATES = {
  alert: {
    subject: '[{{severity | upper}}] {{title}}',
    html: `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px; }
          .header { background: #f8f9fa; border-radius: 8px 8px 0 0; padding: 20px; border: 1px solid #dee2e6; border-bottom: none; }
          .severity-badge { display: inline-block; padding: 4px 12px; border-radius: 20px; font-size: 12px; font-weight: 600; text-transform: uppercase; }
          .severity-critical { background: #f8d7da; color: #721c24; }
          .severity-warning { background: #fff3cd; color: #856404; }
          .severity-info { background: #d1ecf1; color: #0c5460; }
          .content { background: #fff; border: 1px solid #dee2e6; border-top: none; padding: 24px; }
          .content h1 { margin: 0 0 16px; font-size: 24px; color: #212529; }
          .message { font-size: 16px; color: #495057; margin-bottom: 24px; white-space: pre-wrap; }
          .metadata { background: #f8f9fa; border-radius: 4px; padding: 16px; margin-top: 16px; }
          .metadata h2 { margin: 0 0 12px; font-size: 14px; color: #6c757d; text-transform: uppercase; letter-spacing: 0.5px; }
          .metadata table { width: 100%; border-collapse: collapse; }
          .metadata td { padding: 8px 0; border-bottom: 1px solid #dee2e6; }
          .metadata td:first-child { font-weight: 600; color: #6c757d; width: 30%; }
          .metadata td:last-child { color: #212529; }
          .footer { text-align: center; padding: 16px; color: #6c757d; font-size: 12px; }
          .alert-id { font-family: monospace; background: #f8f9fa; padding: 2px 6px; border-radius: 3px; }
        </style>
      </head>
      <body>
        <div class="header">
          <span class="severity-badge severity-{{severity}}">{{severity}}</span>
        </div>
        <div class="content">
          <h1>{{title}}</h1>
          <div class="message">{{message}}</div>
          {{#if metadata}}
          <div class="metadata">
            <h2>Alert Details</h2>
            <table>
              <tr><td>Alert ID</td><td><span class="alert-id">{{alertId}}</span></td></tr>
              <tr><td>Timestamp</td><td>{{timestamp}}</td></tr>
              {{#if source}}<tr><td>Source</td><td>{{source}}</td></tr>{{/if}}
              {{#each metadata}}
              <tr><td>{{@key}}</td><td>{{this}}</td></tr>
              {{/each}}
            </table>
          </div>
          {{/if}}
        </div>
        <div class="footer">
          This alert was generated by the monitoring system. Alert ID: <span class="alert-id">{{alertId}}</span>
        </div>
      </body>
      </html>
    `,
    text: `
[{{severity | upper}}] {{title}}

{{message}}

Alert Details:
- Alert ID: {{alertId}}
- Timestamp: {{timestamp}}
{{#if source}}- Source: {{source}}{{/if}}
{{#each metadata}}
- {{@key}}: {{this}}
{{/each}}

---
This alert was generated by the monitoring system. Alert ID: {{alertId}}
    `.trim(),
  },
  test: {
    subject: 'Test Email from Monitoring System',
    html: `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px; }
          .container { background: #f8f9fa; border-radius: 8px; padding: 32px; text-align: center; }
          .success { color: #28a745; font-size: 48px; margin-bottom: 16px; }
          h1 { color: #212529; margin-bottom: 16px; }
          p { color: #6c757d; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="success">✓</div>
          <h1>Test Email Successful</h1>
          <p>Your email notification channel is configured correctly.</p>
          <p><strong>Timestamp:</strong> {{timestamp}}</p>
          <p><strong>Configuration:</strong> {{configSummary}}</p>
        </div>
      </body>
      </html>
    `,
    text: `
Test Email Successful

Your email notification channel is configured correctly.

Timestamp: {{timestamp}}
Configuration: {{configSummary}}
    `.trim(),
  },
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
    this.templates = { ...DEFAULT_TEMPLATES };
    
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
   * Register a custom template
   * @param {string} templateId - Template identifier
   * @param {EmailTemplate} template - Template definition
   */
  registerTemplate(templateId, template) {
    if (!template.subject || !template.html) {
      throw new Error('Template must have subject and html properties');
    }
    this.templates[templateId] = template;
  }

  /**
   * Render template with variable substitution
   * @param {string} templateId - Template identifier
   * @param {Object} data - Template data
   * @returns {{subject: string, html: string, text: string}}
   */
  renderTemplate(templateId, data) {
    const template = this.templates[templateId];
    if (!template) {
      throw new Error(`Template not found: ${templateId}`);
    }

    const render = (str) => {
      if (!str) return '';
      return str.replace(/\{\{([^}]+)\}\}/g, (match, expr) => {
        const parts = expr.trim().split('|');
        let value = this._getNestedValue(data, parts[0].trim());
        
        // Apply filters
        for (let i = 1; i < parts.length; i++) {
          const filter = parts[i].trim();
          value = this._applyFilter(value, filter);
        }
        
        return value !== undefined && value !== null ? String(value) : '';
      });
    };

    // Handle conditionals {{#if condition}}...{{/if}}
    const processConditionals = (str) => {
      return str.replace(/\{\{#if\s+([^}]+)\}\}([\s\S]*?)\{\{\/if\}\}/g, (match, condition, content) => {
        const value = this._getNestedValue(data, condition.trim());
        return value ? content : '';
      });
    };

    // Handle loops {{#each obj}}...{{/each}}
    const processLoops = (str) => {
      return str.replace(/\{\{#each\s+([^}]+)\}\}([\s\S]*?)\{\{\/each\}\}/g, (match, objPath, content) => {
        const obj = this._getNestedValue(data, objPath.trim());
        if (!obj || typeof obj !== 'object') return '';
        
        return Object.entries(obj).map(([key, value]) => {
          return content
            .replace(/\{\{@key\}\}/g, key)
            .replace(/\{\{this\}\}/g, String(value))
            .replace(/\{\{([^}]+)\}\}/g, (m, expr) => {
              const val = this._getNestedValue({ [expr.trim()]: value }, expr.trim());
              return val !== undefined ? String(val) : '';
            });
        }).join('');
      });
    };

    let subject = render(template.subject);
    let html = processLoops(processConditionals(render(template.html)));
    let text = template.text ? processLoops(processConditionals(render(template.text))) : this._htmlToText(html);

    return { subject, html, text };
  }

  _getNestedValue(obj, path) {
    return path.split('.').reduce((current, key) => current?.[key], obj);
  }

  _applyFilter(value, filter) {
    switch (filter) {
      case 'upper':
        return String(value).toUpperCase();
      case 'lower':
        return String(value).toLowerCase();
      case 'json':
        return JSON.stringify(value, null, 2);
      default:
        return value;
    }
  }

  _htmlToText(html) {
    return html
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Send email with retry logic
   * @param {EmailMessagePayload} payload - Email payload
   * @returns {Promise<EmailDeliveryResult>}
   */
  async send(payload) {
    if (!this.initialized) {
      await this.initialize();
    }

    const startTime = Date.now();
    let lastError = null;
    let messageId = null;
    let attempts = 0;

    // Prepare email options
    const mailOptions = await this._prepareMailOptions(payload);

    for (attempts = 1; attempts <= this.config.maxRetries; attempts++) {
      try {
        const info = await this.transporter.sendMail(mailOptions);
        messageId = info.messageId;
        
        const latencyMs = Date.now() - startTime;
        this.sentCount++;
        this.totalLatencyMs += latencyMs;
        
        const result = {
          success: true,
          messageId,
          attempts,
          latencyMs,
        };
        
        this.emit('sent', result);
        return result;
      } catch (error) {
        lastError = error;
        this.lastError = error;
        
        // Check if error is retryable
        if (!this._isRetryableError(error) || attempts === this.config.maxRetries) {
          break;
        }
        
        // Exponential backoff with jitter
        const delay = this.config.retryBaseDelay * Math.pow(2, attempts - 1) + Math.random() * 100;
        await this._sleep(delay);
        
        this.emit('retry', { attempt: attempts, error: error.message, nextDelay: delay });
      }
    }

    const latencyMs = Date.now() - startTime;
    this.failedCount++;
    this.totalLatencyMs += latencyMs;

    const result = {
      success: false,
      messageId,
      attempts,
      latencyMs,
      error: lastError,
    };

    this.emit('failed', result);
    return result;
  }

  /**
   * Send alert email (backward compatibility with AlertingService)
   * @param {AlertPayload} alert - Alert payload
   * @param {Object} [options] - Additional options