export interface SlackChannelConfig {
  webhookUrl: string;
  channel?: string;
  username?: string;
  iconEmoji?: string;
  iconUrl?: string;
  timeoutMs?: number;
  retryAttempts?: number;
  retryDelayMs?: number;
}

export interface SlackMessagePayload {
  text?: string;
  blocks?: SlackBlock[];
  attachments?: SlackAttachment[];
  threadTs?: string;
  channel?: string;
  username?: string;
  iconEmoji?: string;
  iconUrl?: string;
  unfurlLinks?: boolean;
  unfurlMedia?: boolean;
  linkNames?: boolean;
  parse?: 'full' | 'none';
}

export interface SlackBlock {
  type: 'section' | 'divider' | 'header' | 'context' | 'image' | 'actions' | 'input' | 'file' | 'rich_text';
  block_id?: string;
  text?: SlackTextObject;
  fields?: SlackTextObject[];
  accessory?: SlackElement;
  elements?: SlackElement[];
  image_url?: string;
  alt_text?: string;
  title?: SlackTextObject;
}

export interface SlackTextObject {
  type: 'plain_text' | 'mrkdwn';
  text: string;
  emoji?: boolean;
  verbatim?: boolean;
}

export interface SlackElement {
  type: 'button' | 'datepicker' | 'checkboxes' | 'radio_buttons' | 'select' | 'multi_select' | 'overflow' | 'plain_text_input' | 'image' | 'rich_text_section' | 'rich_text_list' | 'rich_text_preformatted' | 'rich_text_quote';
  action_id?: string;
  text?: SlackTextObject;
  url?: string;
  value?: string;
  style?: 'primary' | 'danger';
  confirm?: SlackConfirmObject;
  options?: SlackOptionObject[];
  option_groups?: SlackOptionGroupObject[];
  initial_option?: SlackOptionObject;
  initial_options?: SlackOptionObject[];
  initial_date?: string;
  placeholder?: SlackTextObject;
  multiline?: boolean;
  min_length?: number;
  max_length?: number;
  dispatch_action_config?: SlackDispatchActionConfig;
  focus_on_load?: boolean;
  image_url?: string;
  alt_text?: string;
}

export interface SlackConfirmObject {
  title: SlackTextObject;
  text: SlackTextObject;
  confirm: SlackTextObject;
  deny: SlackTextObject;
  style?: 'primary' | 'danger';
}

export interface SlackOptionObject {
  text: SlackTextObject;
  value: string;
  description?: SlackTextObject;
  url?: string;
}

export interface SlackOptionGroupObject {
  label: SlackTextObject;
  options: SlackOptionObject[];
}

export interface SlackDispatchActionConfig {
  trigger_actions_on?: ('on_enter_pressed' | 'on_character_entered')[];
}

export interface SlackAttachment {
  color?: string | 'good' | 'warning' | 'danger' | '#hex';
  fallback?: string;
  callback_id?: string;
  id?: number;
  author_name?: string;
  author_link?: string;
  author_icon?: string;
  author_subname?: string;
  title?: string;
  title_link?: string;
  pretext?: string;
  text?: string;
  fields?: SlackAttachmentField[];
  image_url?: string;
  thumb_url?: string;
  footer?: string;
  footer_icon?: string;
  ts?: number;
  markdown_in?: ('pretext' | 'text' | 'fields')[];
}

export interface SlackAttachmentField {
  title: string;
  value: string;
  short?: boolean;
}

export interface SlackDeliveryResult {
  success: boolean;
  messageId?: string;
  error?: SlackDeliveryError;
  timestamp: Date;
  responseMetadata?: SlackResponseMetadata;
}

export interface SlackDeliveryError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
  retryable: boolean;
  statusCode?: number;
  responseBody?: string;
}

export interface SlackResponseMetadata {
  httpStatusCode: number;
  responseTimeMs: number;
  rateLimitRemaining?: number;
  rateLimitReset?: number;
  requestId?: string;
}

export type SlackNotificationChannel = {
  readonly channelType: 'slack';
  readonly config: SlackChannelConfig;
  send(payload: SlackMessagePayload): Promise<SlackDeliveryResult>;
  validateConfig(): Promise<{ valid: boolean; errors: string[] }>;
  testConnection(): Promise<SlackDeliveryResult>;
};