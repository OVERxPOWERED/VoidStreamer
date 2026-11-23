/**
 * Alerting System Type Definitions
 * 
 * Provides type-safe contracts for alerting rules, notification channels,
 * and alert payloads to enable robust alerting system integration.
 * 
 * @module types/alerting
 * @version 1.0.0
 */

/**
 * Enumeration of supported alert conditions.
 * Each condition represents a specific metric or state that can trigger an alert.
 */
export enum AlertCondition {
  /** CPU usage exceeds threshold */
  CPU_HIGH = 'CPU_HIGH',
  /** Memory usage exceeds threshold */
  MEMORY_HIGH = 'MEMORY_HIGH',
  /** Stream is down or unreachable */
  STREAM_DOWN = 'STREAM_DOWN',
  /** Scheduler has excessive backlog */
  SCHEDULER_BACKLOG = 'SCHEDULER_BACKLOG',
  /** Cache hit rate falls below threshold */
  CACHE_HIT_RATE_LOW = 'CACHE_HIT_RATE_LOW',
  /** Circuit breaker is in open state */
  CIRCUIT_BREAKER_OPEN = 'CIRCUIT_BREAKER_OPEN',
}

/**
 * Enumeration of alert severity levels.
 * Determines notification urgency and escalation behavior.
 */
export enum AlertSeverity {
  /** Informational alert - no immediate action required */
  INFO = 'INFO',
  /** Warning alert - attention needed but not critical */
  WARNING = 'WARNING',
  /** Critical alert - immediate action required */
  CRITICAL = 'CRITICAL',
}

/**
 * Configuration for webhook notification channels.
 */
export interface WebhookConfig {
  /** Target URL for webhook delivery */
  url: string;
  /** HTTP method to use (default: POST) */
  method?: 'POST' | 'PUT' | 'PATCH';
  /** Custom headers to include in the request */
  headers?: Record<string, string>;
  /** Request timeout in milliseconds (default: 10000) */
  timeoutMs?: number;
  /** Number of retry attempts (default: 3) */
  retryAttempts?: number;
  /** Delay between retries in milliseconds (default: 1000) */
  retryDelayMs?: number;
}

/**
 * Configuration for email notification channels.
 */
export interface EmailConfig {
  /** Recipient email addresses */
  to: string[];
  /** CC email addresses */
  cc?: string[];
  /** BCC email addresses */
  bcc?: string[];
  /** Email subject template (supports {{ruleName}}, {{severity}}, {{message}}) */
  subjectTemplate?: string;
  /** Email body template (supports {{ruleName}}, {{severity}}, {{message}}, {{metricValue}}, {{threshold}}) */
  bodyTemplate?: string;
  /** Whether to send as HTML (default: false) */
  isHtml?: boolean;
}

/**
 * Configuration for Slack notification channels.
 */
export interface SlackConfig {
  /** Slack webhook URL or bot token */
  webhookUrl?: string;
  /** Bot token for Slack API (alternative to webhook) */
  botToken?: string;
  /** Channel ID or name (e.g., '#alerts' or 'C1234567890') */
  channel: string;
  /** Username to display for the bot (default: 'Alerting Bot') */
  username?: string;
  /** Emoji icon for the bot (default: ':warning:') */
  iconEmoji?: string;
  /** URL to an icon image for the bot */
  iconUrl?: string;
  /** Whether to use blocks formatting (default: true) */
  useBlocks?: boolean;
  /** Custom message template (supports {{ruleName}}, {{severity}}, {{message}}) */
  messageTemplate?: string;
}

/**
 * Union type for notification channel configurations.
 */
export type NotificationChannelConfig = WebhookConfig | EmailConfig | SlackConfig;

/**
 * Represents a notification channel for alert delivery.
 */
export interface NotificationChannel {
  /** Unique identifier for the channel */
  id: string;
  /** Human-readable name for the channel */
  name: string;
  /** Type of notification channel */
  type: 'webhook' | 'email' | 'slack';
  /** Channel-specific configuration */
  config: NotificationChannelConfig;
  /** Whether the channel is enabled (default: true) */
  enabled: boolean;
  /** Severity levels this channel should receive (default: all) */
  severityFilter?: AlertSeverity[];
  /** Alert condition types this channel should receive (default: all) */
  conditionFilter?: AlertCondition[];
  /** Channel creation timestamp (ISO 8601) */
  createdAt: string;
  /** Channel last updated timestamp (ISO 8601) */
  updatedAt: string;
}

/**
 * Represents an alerting rule definition.
 */
export interface AlertRule {
  /** Unique identifier for the rule */
  id: string;
  /** Human-readable name for the rule */
  name: string;
  /** Description of what this rule monitors */
  description?: string;
  /** The condition that triggers this alert */
  condition: AlertCondition;
  /** Threshold value that triggers the alert */
  threshold: number;
  /** Comparison operator for threshold evaluation */
  operator: 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | 'neq';
  /** Severity level when alert fires */
  severity: AlertSeverity;
  /** Cooldown period in milliseconds before re-firing */
  cooldownMs: number;
  /** Notification channel IDs to notify when alert fires */
  notificationChannelIds: string[];
  /** Whether the rule is enabled (default: true) */
  enabled: boolean;
  /** Labels for grouping and filtering */
  labels?: Record<string, string>;
  /** Rule creation timestamp (ISO 8601) */
  createdAt: string;
  /** Rule last updated timestamp (ISO 8601) */
  updatedAt: string;
}

/**
 * Represents the current state of an alert rule.
 */
export interface AlertState {
  /** The rule ID this state belongs to */
  ruleId: string;
  /** Whether the alert is currently firing */
  firing: boolean;
  /** Timestamp when the alert last fired (ISO 8601) */
  lastFired?: string;
  /** Timestamp when the alert last resolved (ISO 8601) */
  lastResolved?: string;
  /** Total number of times this alert has fired */
  fireCount: number;
  /** Current metric value that triggered the alert */
  currentValue?: number;
  /** Additional context about the current state */
  context?: Record<string, unknown>;
}

/**
 * Payload delivered when an alert fires or resolves.
 */
export interface AlertPayload {
  /** The rule ID that triggered this alert */
  ruleId: string;
  /** The rule name for display purposes */
  ruleName: string;
  /** The severity of this alert */
  severity: AlertSeverity;
  /** Human-readable alert message */
  message: string;
  /** Timestamp when the alert fired (ISO 8601) */
  timestamp: string;
  /** The metric value that triggered the alert */
  metricValue: number;
  /** The threshold that was breached */
  threshold: number;
  /** The condition that was evaluated */
  condition: AlertCondition;
  /** The comparison operator used */
  operator: AlertRule['operator'];
  /** Labels associated with the alert */
  labels?: Record<string, string>;
  /** Whether this is a firing (true) or resolution (false) event */
  firing: boolean;
  /** Previous state before this event */
  previousState?: AlertState;
}

/**
 * Event emitted when an alert fires or resolves.
 */
export interface AlertFiredEvent {
  /** Unique event identifier */
  eventId: string;
  /** The alert payload */
  payload: AlertPayload;
  /** Timestamp when the event was emitted (ISO 8601) */
  emittedAt: string;
  /** Notification channels that were notified */
  notifiedChannels: string[];
  /** Delivery results for each channel */
  deliveryResults: NotificationDeliveryResult[];
}

/**
 * Result of a notification delivery attempt.
 */
export interface NotificationDeliveryResult {
  /** The channel ID that was attempted */
  channelId: string;
  /** The channel type */
  channelType: NotificationChannel['type'];
  /** Whether the delivery succeeded */
  success: boolean;
  /** HTTP status code (for webhook/slack) */
  statusCode?: number;
  /** Error message if delivery failed */
  error?: string;
  /** Timestamp of delivery attempt (ISO 8601) */
  attemptedAt: string;
  /** Duration of delivery attempt in milliseconds */
  durationMs: number;
  /** Number of retry attempts made */
  retryCount: number;
}

/**
 * Configuration for the alerting system.
 */
export interface AlertingConfig {
  /** Default cooldown period in milliseconds */
  defaultCooldownMs: number;
  /** Maximum number of concurrent alert evaluations */
  maxConcurrentEvaluations: number;
  /** Interval for evaluating alert rules in milliseconds */
  evaluationIntervalMs: number;
  /** Whether to persist alert state to storage */
  persistState: boolean;
  /** Storage key prefix for persisted state */
  storageKeyPrefix: string;
  /** Default notification channels for new rules */
  defaultNotificationChannelIds: string[];
}

/**
 * Result of evaluating an alert rule.
 */
export interface AlertEvaluationResult {
  /** The rule that was evaluated */
  ruleId: string;
  /** Whether the condition was met */
  conditionMet: boolean;
  /** The current metric value */
  metricValue: number;
  /** The threshold that was compared against */
  threshold: number;
  /** Timestamp of evaluation (ISO 8601) */
  evaluatedAt: string;
  /** Error if evaluation failed */
  error?: string;
}

/**
 * Metric data point for alert evaluation.
 */
export interface AlertMetric {
  /** Metric name/identifier */
  name: string;
  /** Metric value */
  value: number;
  /** Metric timestamp (ISO 8601) */
  timestamp: string;
  /** Additional labels/dimensions */
  labels?: Record<string, string>;
}

/**
 * Template context for notification rendering.
 */
export interface NotificationTemplateContext {
  /** The alert rule */
  rule: AlertRule;
  /** The alert payload */
  payload: AlertPayload;
  /** Current alert state */
  state: AlertState;
  /** Current timestamp (ISO 8601) */
  now: string;
  /** Formatted timestamp */
  formattedTime: string;
}