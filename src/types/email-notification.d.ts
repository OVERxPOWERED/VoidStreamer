import type { NotificationChannel } from '../utils/alerting.d.ts';

/**
 * Configuration options for the SMTP email delivery channel.
 * Extends the base NotificationChannel for interface compatibility.
 */
export interface EmailChannelConfig extends NotificationChannel {
  /** SMTP server hostname or IP address. */
  host: string;
  /** SMTP server port (typically 25, 465, or 587). */
  port: number;
  /** Use TLS/SSL connection (true for port 465, false for 25/587 with STARTTLS). */
  secure: boolean;
  /** Authentication credentials for the SMTP server. */
  auth: {
    /** SMTP username. */
    user: string;
    /** SMTP password or app-specific password. */
    pass: string;
  };
  /** Sender email address displayed in the From header. */
  fromAddress: string;
  /** Optional sender name displayed alongside the email address. */
  fromName?: string;
  /** Maximum number of delivery retry attempts. Default: 3. */
  retryAttempts?: number;
  /** Connection and socket timeout in milliseconds. Default: 30000. */
  timeoutMs?: number;
  /** Optional list of default CC recipients. */
  defaultCc?: string[];
  /** Optional list of default BCC recipients. */
  defaultBcc?: string[];
  /** Enable debug logging for SMTP transactions. Default: false. */
  debug?: boolean;
}

/**
 * Template definition for email notifications with variable substitution support.
 */
export interface EmailTemplate {
  /** Email subject line with optional {{variable}} placeholders. */
  subject: string;
  /** HTML email body with optional {{variable}} placeholders. */
  htmlBody: string;
  /** Plain text email body with optional {{variable}} placeholders. */
  textBody: string;
  /** Default variable values used when rendering the template. */
  variables?: Record<string, string | number | boolean | null | undefined>;
}

/**
 * Result of an email delivery attempt.
 */
export interface EmailDeliveryResult {
  /** Whether the email was successfully accepted by the SMTP server. */
  success: boolean;
  /** Unique message identifier assigned by the SMTP server (if successful). */
  messageId?: string;
  /** Error message if delivery failed. */
  error?: string;
  /** ISO 8601 timestamp of the delivery attempt. */
  timestamp: string;
  /** Number of attempts made for this delivery. */
  attempts: number;
  /** Whether the failure is retryable (transient error). */
  isRetryable: boolean;
  /** SMTP response code (if available). */
  responseCode?: number;
  /** SMTP response message (if available). */
  responseMessage?: string;
}