'use strict';

const fs = require('fs');
const path = require('path');
const { promisify } = require('util');

const writeFile = promisify(fs.writeFile);
const readFile = promisify(fs.readFile);
const rename = promisify(fs.rename);
const mkdir = promisify(fs.mkdir);
const access = promisify(fs.access);
const unlink = promisify(fs.unlink);

const {
  NotificationPreferences,
  ChannelOverride,
  DEFAULT_PREFERENCES,
  validatePreferences as validatePrefsSchema
} = require('../types/notification-preferences.d.ts');

class NotificationPreferencesService {
  constructor(options = {}) {
    this.storagePath = options.storagePath || './data/notification-preferences.json';
    this.defaultPreferences = options.defaultPreferences || DEFAULT_PREFERENCES;
    this._cache = new Map();
    this._writeLock = Promise.resolve();
    this._initialized = false;
  }

  async initialize() {
    if (this._initialized) return;
    
    const dir = path.dirname(this.storagePath);
    try {
      await access(dir);
    } catch {
      await mkdir(dir, { recursive: true });
    }
    
    try {
      await access(this.storagePath);
    } catch {
      await this._persistToDisk({});
    }
    
    this._initialized = true;
  }

  _validateUserId(userId) {
    if (!userId || typeof userId !== 'string' || userId.trim() === '') {
      throw new Error('userId must be a non-empty string');
    }
    return userId.trim();
  }

  _validateChannelId(channelId) {
    if (!channelId || typeof channelId !== 'string' || channelId.trim() === '') {
      throw new Error('channelId must be a non-empty string');
    }
    return channelId.trim();
  }

  async _loadAllPreferences() {
    await this.initialize();
    const data = await readFile(this.storagePath, 'utf8');
    return JSON.parse(data);
  }

  async _persistToDisk(data) {
    await this.initialize();
    const tempPath = `${this.storagePath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2)}`;
    await writeFile(tempPath, JSON.stringify(data, null, 2), 'utf8');
    await rename(tempPath, this.storagePath);
  }

  async _withWriteLock(operation) {
    this._writeLock = this._writeLock.then(() => operation()).catch(err => {
      throw err;
    });
    return this._writeLock;
  }

  validatePreferences(prefs) {
    return validatePrefsSchema(prefs);
  }

  async loadPreferences(userId) {
    const validatedUserId = this._validateUserId(userId);
    
    if (this._cache.has(validatedUserId)) {
      return { ...this._cache.get(validatedUserId) };
    }

    const allPrefs = await this._loadAllPreferences();
    const userPrefs = allPrefs[validatedUserId] || this.defaultPreferences;
    const merged = { ...this.defaultPreferences, ...userPrefs };
    
    this._cache.set(validatedUserId, merged);
    return { ...merged };
  }

  async savePreferences(userId, preferences) {
    const validatedUserId = this._validateUserId(userId);
    const validation = this.validatePreferences(preferences);
    
    if (!validation.valid) {
      throw new Error(`Invalid preferences: ${validation.errors.join(', ')}`);
    }

    return this._withWriteLock(async () => {
      const allPrefs = await this._loadAllPreferences();
      allPrefs[validatedUserId] = { ...this.defaultPreferences, ...preferences };
      await this._persistToDisk(allPrefs);
      this._cache.set(validatedUserId, allPrefs[validatedUserId]);
      return { ...allPrefs[validatedUserId] };
    });
  }

  async getEffectivePreferences(userId, channelId) {
    const validatedUserId = this._validateUserId(userId);
    const validatedChannelId = this._validateChannelId(channelId);
    
    const userPrefs = await this.loadPreferences(validatedUserId);
    
    if (!userPrefs.channelOverrides || !userPrefs.channelOverrides[validatedChannelId]) {
      return { ...userPrefs };
    }

    const override = userPrefs.channelOverrides[validatedChannelId];
    return {
      ...userPrefs,
      ...override,
      channelOverrides: undefined
    };
  }

  async updateChannelOverride(userId, channelId, overrides) {
    const validatedUserId = this._validateUserId(userId);
    const validatedChannelId = this._validateChannelId(channelId);
    
    if (!overrides || typeof overrides !== 'object') {
      throw new Error('overrides must be an object');
    }

    const overrideValidation = validatePrefsSchema(overrides);
    if (!overrideValidation.valid) {
      throw new Error(`Invalid override preferences: ${overrideValidation.errors.join(', ')}`);
    }

    return this._withWriteLock(async () => {
      const allPrefs = await this._loadAllPreferences();
      const userPrefs = allPrefs[validatedUserId] || { ...this.defaultPreferences };
      
      if (!userPrefs.channelOverrides) {
        userPrefs.channelOverrides = {};
      }
      
      userPrefs.channelOverrides[validatedChannelId] = {
        ...userPrefs.channelOverrides[validatedChannelId],
        ...overrides
      };
      
      allPrefs[validatedUserId] = userPrefs;
      await this._persistToDisk(allPrefs);
      this._cache.set(validatedUserId, userPrefs);
      
      return { ...userPrefs };
    });
  }

  async resetToDefaults(userId) {
    const validatedUserId = this._validateUserId(userId);
    
    return this._withWriteLock(async () => {
      const allPrefs = await this._loadAllPreferences();
      delete allPrefs[validatedUserId];
      await this._persistToDisk(allPrefs);
      this._cache.delete(validatedUserId);
      return { ...this.defaultPreferences };
    });
  }

  async deletePreferences(userId) {
    const validatedUserId = this._validateUserId(userId);
    
    return this._withWriteLock(async () => {
      const allPrefs = await this._loadAllPreferences();
      const existed = validatedUserId in allPrefs;
      delete allPrefs[validatedUserId];
      await this._persistToDisk(allPrefs);
      this._cache.delete(validatedUserId);
      return existed;
    });
  }

  async getAllUserIds() {
    const allPrefs = await this._loadAllPreferences();
    return Object.keys(allPrefs);
  }

  clearCache() {
    this._cache.clear();
  }
}

const defaultInstance = new NotificationPreferencesService();

module.exports = {
  NotificationPreferencesService,
  default: defaultInstance
};