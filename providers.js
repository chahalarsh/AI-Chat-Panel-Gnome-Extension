// Shared by extension.js, client.js and prefs.js.
// "format" decides which wire protocol is spoken; the rest are UI presets.
export const PROVIDERS = {
    anthropic: {
        label: 'Anthropic (Claude)',
        format: 'anthropic',
        baseUrl: 'https://api.anthropic.com/v1',
        model: 'claude-sonnet-5-5',
        needsKey: true,
    },
    openai: {
        label: 'OpenAI',
        format: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        needsKey: true,
    },
    openrouter: {
        label: 'OpenRouter',
        format: 'openai',
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'openrouter/auto',
        needsKey: true,
    },
    gemini: {
        label: 'Google Gemini (OpenAI-compatible)',
        format: 'openai',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        model: 'gemini-2.5-flash',
        needsKey: true,
    },
    ollama: {
        label: 'Ollama (local)',
        format: 'openai',
        baseUrl: 'http://localhost:11434/v1',
        model: 'llama3.2',
        needsKey: false,
    },
    custom: {
        label: 'Custom (OpenAI-compatible)',
        format: 'openai',
        baseUrl: '',
        model: '',
        needsKey: false,
    },
};
