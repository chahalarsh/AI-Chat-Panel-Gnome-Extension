# AI Chat Panel

A streaming AI chatbot for the GNOME desktop environment. AI Chat integrates directly into the GNOME top panel, allowing you to interact with AI models without opening a separate application.

## Features

- **Top-panel integration:** Access the chatbot from the GNOME Shell top panel.
- **Multiple AI providers:** Connect to Anthropic, OpenAI, OpenRouter, Google Gemini, Ollama, or a custom OpenAI-compatible API.
- **Customizable settings:** Configure the API provider, base URL, model, API key, and system prompt.
- **Conversation history:** Maintain context across messages within the current chat session.
- **Markdown formatting:** Display formatted assistant responses, including headings, bold text, lists, and code.
- **Keyboard shortcut:** Open the chat using a configurable keyboard shortcut.
- **Copy responses:** Copy individual assistant responses to the clipboard.
- **Local AI support:** Connect to Ollama running on your computer without requiring an API key.

## Supported providers

AI Chat supports the following providers:

1. Anthropic 
2. OpenAI 
3. OpenRouter 
4. Google Gemini 
5. Ollama 
6. Custom Provider

The model names and API endpoints can be changed in the extension preferences.

OpenAI-compatible providers use the Chat Completions API with streaming enabled. Anthropic uses its Messages API.

## Requirements

- GNOME Shell 50 or 51
- A compatible Linux distribution running GNOME Shell
- An API key for providers that require authentication
- An internet connection for cloud-based providers

For local inference, Ollama must be installed and running, with the desired model available locally.

## Installation

### Install from GitHub

Downloaded the ZIP archive from release page and then run the command below in your terminal where you downloaded the zip file.

```
gnome-extensions install --force ai-chat-panel@chahalarsh.github.io.zip
```

Then log out and log back in to your GNOME session.


## Configuration

Open the extension preferences:

```
gnome-extensions prefs ai-chat-panel@chahalarsh.github.io
```

The preferences window allows you to configure:

- **Provider:** Select an AI provider.
- **API base URL:** Set the provider's API endpoint.
- **Model name:** Specify the model to use.
- **API key:** Enter the API key for the selected provider.
- **Max reply tokens:** Configure the maximum reply length for Anthropic.
- **System prompt:** Customize the assistant's behavior.
- **Keyboard shortcut:** Set the shortcut used to open the chat.

Selecting a provider automatically fills in its default API URL and model. Both can be edited afterward.

### Using Ollama

To use a local model:

1. Install Ollama and start its local server.
2. Download a model using Ollama.
3. Open the AI Chat preferences.
4. Select Ollama as the provider.
5. Choose a model available on your Ollama installation.

The default Ollama endpoint is:

```text
http://localhost:11434/v1
```

No API key is required for the default local Ollama configuration.

## Usage

1. Click the AI Chat icon in the GNOME top panel, or use the configured keyboard shortcut.
2. Enter your message in the input field.
3. Press Enter or click the Send button.
4. The assistant's response will stream into the chat window.

Additional controls:

- **Shift + Enter:** Insert a newline in the message.
- **Stop:** Cancel an ongoing response.
- **Clear:** Clear the current conversation.
- **Copy:** Copy an assistant response to the clipboard.
- **Settings:** Open the extension preferences.

## Security and privacy

- API keys are stored in GNOME's GSettings/dconf configuration and are not encrypted by this extension.
- Do not share your API keys, dconf database, or screenshots containing your credentials.
- Messages are sent to the AI provider configured in the extension preferences.
- Conversation history is maintained in memory during the current chat session. It is not saved as a persistent chat history by the extension.
- When using Ollama, requests are sent to the configured local endpoint.
