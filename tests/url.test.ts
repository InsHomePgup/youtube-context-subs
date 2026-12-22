import { describe, expect, it } from 'vitest';
import {
  apiOriginPattern,
  describeEndpoint,
  isValidHttpUrl,
  normalizeChatCompletionsUrl,
  normalizeTranscriptionsUrl,
} from '@/core/translate/url';

describe('normalizeChatCompletionsUrl', () => {
  it('appends /v1/chat/completions to a bare origin', () => {
    expect(normalizeChatCompletionsUrl('https://api.openai.com')).toBe(
      'https://api.openai.com/v1/chat/completions',
    );
  });

  it('appends only /chat/completions when a version segment exists', () => {
    expect(normalizeChatCompletionsUrl('https://api.deepseek.com/v1/')).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    );
    expect(normalizeChatCompletionsUrl('https://openrouter.ai/api/v1')).toBe(
      'https://openrouter.ai/api/v1/chat/completions',
    );
    expect(normalizeChatCompletionsUrl('https://generativelanguage.googleapis.com/v1beta/openai')).toBe(
      'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    );
  });

  it('keeps a full endpoint as-is', () => {
    expect(normalizeChatCompletionsUrl('https://relay.example.com/custom/chat/completions/')).toBe(
      'https://relay.example.com/custom/chat/completions',
    );
  });

  it('adds https:// when the scheme is missing', () => {
    expect(normalizeChatCompletionsUrl('api.openai.com/v1')).toBe(
      'https://api.openai.com/v1/chat/completions',
    );
  });

  it('keeps http and ports for local servers', () => {
    expect(normalizeChatCompletionsUrl('http://localhost:11434/v1')).toBe(
      'http://localhost:11434/v1/chat/completions',
    );
  });

  it('returns an empty string for blank input', () => {
    expect(normalizeChatCompletionsUrl('   ')).toBe('');
  });
});

describe('normalizeTranscriptionsUrl', () => {
  it('targets /audio/transcriptions', () => {
    expect(normalizeTranscriptionsUrl('https://api.openai.com/v1')).toBe(
      'https://api.openai.com/v1/audio/transcriptions',
    );
    expect(normalizeTranscriptionsUrl('https://api.groq.com/openai/v1/')).toBe(
      'https://api.groq.com/openai/v1/audio/transcriptions',
    );
    expect(normalizeTranscriptionsUrl('https://example.com/v1/audio/transcriptions')).toBe(
      'https://example.com/v1/audio/transcriptions',
    );
  });
});

describe('apiOriginPattern', () => {
  it('strips port and path', () => {
    expect(apiOriginPattern('http://localhost:11434/v1')).toBe('http://localhost/*');
    expect(apiOriginPattern('https://api.openai.com/v1/chat/completions')).toBe(
      'https://api.openai.com/*',
    );
    expect(apiOriginPattern('api.deepseek.com/v1')).toBe('https://api.deepseek.com/*');
  });

  it('rejects invalid or non-http schemes', () => {
    expect(apiOriginPattern('')).toBeNull();
    expect(apiOriginPattern('ftp://example.com')).toBeNull();
    expect(apiOriginPattern('not a url')).toBeNull();
  });
});

describe('isValidHttpUrl / describeEndpoint', () => {
  it('validates http(s) urls', () => {
    expect(isValidHttpUrl('https://api.openai.com/v1')).toBe(true);
    expect(isValidHttpUrl('api.openai.com/v1')).toBe(true);
    expect(isValidHttpUrl('http://localhost:11434')).toBe(true);
    expect(isValidHttpUrl('ftp://example.com')).toBe(false);
    expect(isValidHttpUrl('')).toBe(false);
  });

  it('hides query strings and credentials in endpoint labels', () => {
    expect(describeEndpoint('https://user:pass@api.example.com/v1/chat/completions?key=1')).toBe(
      'api.example.com/v1/chat/completions',
    );
  });
});
