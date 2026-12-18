const axios = require('axios');
const { EventEmitter } = require('events');

/**
 * Slack Channel Configuration Schema
 * @typedef {Object} SlackChannelConfig
 * @property {string} webhookUrl - Slack incoming webhook URL
 * @property {string} [channel] - Default channel override
 * @property {string} [username] - Bot username
 * @property {string} [iconEmoji] - Bot icon emoji
 * @property {string} [iconUrl] - Bot icon URL
 * @property {number} [timeout=10000] - Request timeout in ms
 * @property {number} [maxRetries=3] - Maximum retry attempts
 * @property {number} [baseRetryDelay=1000] - Base delay for exponential backoff in ms
 * @property {number} [maxRetryDelay=30000] - Maximum retry delay in ms
 * @property {boolean} [enableDeliveryTracking=true] - Track delivery results
 */

/**
 * Slack Message Payload
 * @typedef {Object} SlackMessagePayload
 * @property {string} [text] - Plain text message
 * @property {Object[]} [blocks] - Block Kit blocks
 * @property {Object[]} [attachments] - Legacy attachments
 * @property {string} [channel] - Channel override
 * @property {string} [threadTs] - Thread timestamp for replies
 * @property {string} [username] - Username override
 * @property {string} [iconEmoji] - Icon emoji override
 * @property {string} [iconUrl] - Icon URL override
 * @property {boolean} [linkNames=true] - Link channel/user names
 * @property {boolean} [unfurlLinks=true] - Unfurl links
 * @property {boolean} [unfurlMedia=true] - Unfurl media
 */

/**
 * Delivery Result
 * @typedef {Object} DeliveryResult
 * @property {boolean} success - Whether delivery succeeded
 * @property {string} [messageId] - Slack message timestamp (ts)
 * @property {string} [channel] - Channel where message was posted
 * @property {Error} [error] - Error if failed
 * @property {number} attempts - Number of attempts made
 * @property {number} totalDuration - Total time in ms
 * @property {Object} [response] - Slack API response
 */

class SlackNotificationChannel extends EventEmitter {
  /**
   * @param {SlackChannelConfig} config
   */
  constructor(config) {
    super();
    this.config = this._validateConfig(config);
    this.httpClient = this._createHttpClient();
    this.deliveryHistory = [];
    this.maxHistorySize = 1000;
  }

  /**
   * Validate and normalize configuration
   * @param {SlackChannelConfig} config
   * @returns {SlackChannelConfig}
   * @private
   */
  _validateConfig(config) {
    if (!config || typeof config !== 'object') {
      throw new Error('SlackChannelConfig is required');
    }

    if (!config.webhookUrl || typeof config.webhookUrl !== 'string') {
      throw new Error('webhookUrl is required and must be a string');
    }

    // Validate webhook URL format
    const webhookUrlPattern = /^https:\/\/hooks\.slack\.com\/services\/[A-Z0-9]+\/[A-Z0-9]+\/[a-zA-Z0-9]+$/;
    if (!webhookUrlPattern.test(config.webhookUrl)) {
      throw new Error('Invalid Slack webhook URL format');
    }

    return {
      webhookUrl: config.webhookUrl,
      channel: config.channel,
      username: config.username,
      iconEmoji: config.iconEmoji,
      iconUrl: config.iconUrl,
      timeout: Math.max(1000, config.timeout || 10000),
      maxRetries: Math.max(0, Math.min(10, config.maxRetries || 3)),
      baseRetryDelay: Math.max(100, config.baseRetryDelay || 1000),
      maxRetryDelay: Math.max(1000, config.maxRetryDelay || 30000),
      enableDeliveryTracking: config.enableDeliveryTracking !== false
    };
  }

  /**
   * Create axios HTTP client with interceptors
   * @returns {axios.AxiosInstance}
   * @private
   */
  _createHttpClient() {
    const client = axios.create({
      baseURL: this.config.webhookUrl,
      timeout: this.config.timeout,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'SlackNotificationChannel/1.0'
      },
      validateStatus: (status) => status < 500 // Don't throw on 4xx, handle manually
    });

    // Request interceptor for logging
    client.interceptors.request.use(
      (config) => {
        this.emit('request', { url: config.url, method: config.method });
        return config;
      },
      (error) => {
        this.emit('requestError', error);
        return Promise.reject(error);
      }
    );

    // Response interceptor for rate limit handling
    client.interceptors.response.use(
      (response) => response,
      (error) => {
        if (error.response) {
          const { status, headers } = error.response;
          
          // Handle rate limiting (429)
          if (status === 429) {
            const retryAfter = headers['retry-after'];
            const delay = retryAfter ? parseInt(retryAfter, 10) * 1000 : this.config.baseRetryDelay;
            error.retryAfter = Math.min(delay, this.config.maxRetryDelay);
            error.isRateLimited = true;
          }
          
          // Handle other retryable errors
          if (status >= 500 || status === 408 || status === 429) {
            error.isRetryable = true;
          }
        } else if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT' || error.code === 'ENOTFOUND') {
          error.isRetryable = true;
        }
        
        return Promise.reject(error);
      }
    );

    return client;
  }

  /**
   * Format message payload for Slack API
   * @param {SlackMessagePayload} payload
   * @returns {Object} Formatted Slack message
   * @private
   */
  _formatMessage(payload) {
    const message = {};

    // Text content
    if (payload.text) {
      message.text = payload.text;
    }

    // Block Kit blocks
    if (payload.blocks && Array.isArray(payload.blocks)) {
      message.blocks = payload.blocks;
    }

    // Legacy attachments
    if (payload.attachments && Array.isArray(payload.attachments)) {
      message.attachments = payload.attachments;
    }

    // Channel override
    if (payload.channel || this.config.channel) {
      message.channel = payload.channel || this.config.channel;
    }

    // Thread timestamp for replies
    if (payload.threadTs) {
      message.thread_ts = payload.threadTs;
    }

    // Username override
    if (payload.username || this.config.username) {
      message.username = payload.username || this.config.username;
    }

    // Icon overrides
    if (payload.iconEmoji || this.config.iconEmoji) {
      message.icon_emoji = payload.iconEmoji || this.config.iconEmoji;
    }
    if (payload.iconUrl || this.config.iconUrl) {
      message.icon_url = payload.iconUrl || this.config.iconUrl;
    }

    // Link handling
    message.link_names = payload.linkNames !== false;
    message.unfurl_links = payload.unfurlLinks !== false;
    message.unfurl_media = payload.unfurlMedia !== false;

    // Ensure at least one content field exists
    if (!message.text && (!message.blocks || message.blocks.length === 0) && (!message.attachments || message.attachments.length === 0)) {
      throw new Error('Message must contain at least one of: text, blocks, or attachments');
    }

    return message;
  }

  /**
   * Calculate exponential backoff delay
   * @param {number} attempt - Current attempt number (0-indexed)
   * @param {number} [retryAfter] - Server-suggested retry delay
   * @returns {number} Delay in milliseconds
   * @private
   */
  _calculateBackoff(attempt, retryAfter) {
    if (retryAfter) {
      return Math.min(retryAfter, this.config.maxRetryDelay);
    }
    
    const delay = this.config.baseRetryDelay * Math.pow(2, attempt);
    const jitter = Math.random() * 0.3 * delay; // 0-30% jitter
    return Math.min(delay + jitter, this.config.maxRetryDelay);
  }

  /**
   * Send a message to Slack with retry logic
   * @param {SlackMessagePayload} payload
   * @returns {Promise<DeliveryResult>}
   */
  async send(payload) {
    const startTime = Date.now();
    let lastError;
    let attempts = 0;

    // Validate payload
    if (!payload || typeof payload !== 'object') {
      throw new Error('Payload is required and must be an object');
    }

    const formattedMessage = this._formatMessage(payload);

    for (attempts = 0; attempts <= this.config.maxRetries; attempts++) {
      try {
        const response = await this.httpClient.post('', formattedMessage);
        
        // Slack returns "ok" on success
        if (response.data && response.data.ok === true) {
          const result = {
            success: true,
            messageId: response.data.ts,
            channel: response.data.channel,
            attempts: attempts + 1,
            totalDuration: Date.now() - startTime,
            response: response.data
          };

          this._recordDelivery(result);
          this.emit('sent', result);
          return result;
        }

        // Slack API error (e.g., channel_not_found, invalid_blocks)
        const error = new Error(response.data.error || 'Slack API error');
        error.slackError = response.data.error;
        error.response = response.data;
        throw error;

      } catch (error) {
        lastError = error;
        
        // Don't retry on client errors (4xx) except rate limiting
        if (error.response && error.response.status >= 400 && error.response.status < 500 && !error.isRateLimited) {
          break;
        }

        // Check if we should retry
        const isLastAttempt = attempts === this.config.maxRetries;
        const isRetryable = error.isRetryable || error.isRateLimited;
        
        if (isLastAttempt || !isRetryable) {
          break;
        }

        // Calculate delay and wait
        const retryAfter = error.retryAfter;
        const delay = this._calculateBackoff(attempts, retryAfter);
        
        this.emit('retry', {
          attempt: attempts + 1,
          maxRetries: this.config.maxRetries,
          delay,
          error: error.message
        });

        await this._sleep(delay);
      }
    }

    // All retries exhausted
    const result = {
      success: false,
      error: lastError,
      attempts: attempts + 1,
      totalDuration: Date.now() - startTime
    };

    this._recordDelivery(result);
    this.emit('failed', result);
    
    // Throw error for caller to handle
    throw lastError;
  }

  /**
   * Send a simple text message
   * @param {string} text
   * @param {Object} [options]
   * @returns {Promise<DeliveryResult>}
   */
  async sendText(text, options = {}) {
    return this.send({ text, ...options });
  }

  /**
   * Send a message with Block Kit blocks
   * @param {Object[]} blocks
   * @param {Object} [options]
   * @returns {Promise<DeliveryResult>}
   */
  async sendBlocks(blocks, options = {}) {
    return this.send({ blocks, ...options });
  }

  /**
   * Send a message with attachments
   * @param {Object[]} attachments
   * @param {Object} [options]
   * @returns {Promise<DeliveryResult>}
   */
  async sendAttachments(attachments, options = {}) {
    return this.send({ attachments, ...options });
  }

  /**
   * Reply to a thread
   * @param {string} threadTs - Thread timestamp
   * @param {SlackMessagePayload} payload
   * @returns {Promise<DeliveryResult>}
   */
  async replyInThread(threadTs, payload) {
    return this.send({ ...payload, threadTs });
  }

  /**
   * Record delivery result in history
   * @param {DeliveryResult} result
   * @private
   */
  _recordDelivery(result) {
    if (!this.config.enableDeliveryTracking) return;

    this.deliveryHistory.unshift({
      ...result,
      timestamp: new Date().toISOString(),
      error: result.error ? {
        message: result.error.message,
        code: result.error.code,
        slackError: result.error.slackError
      } : undefined
    });

    // Trim history
    if (this.deliveryHistory.length > this.maxHistorySize) {
      this.deliveryHistory = this.deliveryHistory.slice(0, this.maxHistorySize);
    }
  }

  /**
   * Get delivery history
   * @param {Object} [options]
   * @param {number} [options.limit=100]
   * @param {boolean} [options.successOnly=false]
   * @param {boolean} [options.failedOnly=false]
   * @returns {DeliveryResult[]}
   */
  getDeliveryHistory(options = {}) {
    const { limit = 100, successOnly = false, failedOnly = false } = options;
    
    let history = this.deliveryHistory;
    
    if (successOnly) {
      history = history.filter(r => r.success);
    } else if (failedOnly) {
      history = history.filter(r => !r.success);
    }
    
    return history.slice(0, limit);
  }

  /**
   * Get delivery statistics
   * @returns {Object}
   */
  getDeliveryStats() {
    const total = this.deliveryHistory.length;
    const successful = this.deliveryHistory.filter(r => r.success).length;
    const failed = total - successful;
    const avgDuration = total > 0 
      ? this.deliveryHistory.reduce((sum, r) => sum + r.totalDuration, 0) / total 
      : 0;
    const avgAttempts = total > 0
      ? this.deliveryHistory.reduce((sum, r) => sum + r.attempts, 0) / total
      : 0;

    return {
      total,
      successful,
      failed,
      successRate: total > 0 ? (successful / total * 100).toFixed(2) + '%' : '0%',
      averageDuration: Math.round(avgDuration),
      averageAttempts: Math.round(avgAttempts * 100) / 100
    };
  }

  /**
   * Clear delivery history
   */
  clearHistory() {
    this.deliveryHistory = [];
    this.emit('historyCleared');
  }

  /**
   * Test the webhook connection
   * @returns {Promise<boolean>}
   */
  async testConnection() {
    try {
      await this.sendText('🔧 Connection test from SlackNotificationChannel');
      return true;
    } catch (error) {
      this.emit('testFailed', error);
      return false;
    }
  }

  /**
   * Sleep utility
   * @param {number} ms
   * @returns {Promise<void>}
   * @private
   */
  _sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Update configuration at runtime
   * @param {Partial<SlackChannelConfig>} newConfig
   */
  updateConfig(newConfig) {
    const updated = { ...this.config, ...newConfig };
    this.config = this._validateConfig(updated);
    
    // Recreate HTTP client if timeout changed
    if (newConfig.timeout) {
      this.httpClient = this._createHttpClient();
    }
    
    this.emit('configUpdated', this.config);
  }

  /**
   * Get current configuration (sanitized)
   * @returns {Object}
   */
  getConfig() {
    return {
      ...this.config,
      webhookUrl: this._maskWebhookUrl(this.config.webhookUrl)
    };
  }

  /**
   * Mask webhook URL for logging
   * @param {string} url
   * @returns {string}
   * @private
   */
  _maskWebhookUrl(url) {
    const parts = url.split('/');
    if (parts.length >= 6) {
      parts[parts.length - 1] = '***';
    }
    return parts.join('/');
  }
}

/**
 * Factory function to create SlackNotificationChannel
 * @param {SlackChannelConfig} config
 * @returns {SlackNotificationChannel}
 */
function createSlackChannel(config) {
  return new SlackNotificationChannel(config);
}

module.exports = {
  SlackNotificationChannel,
  createSlackChannel
};