/** IPC channel names — the complete allowlist between renderer and main. */
export const IPC = {
  // settings
  SettingsGet: 'blob:settings:get',
  SettingsSet: 'blob:settings:set',
  SettingsResetPrivacy: 'blob:settings:privacy-reset',

  // app
  AppInfo: 'blob:app:info',
  HardwareInfo: 'blob:hardware:info',
  Quit: 'blob:app:quit',

  // windows
  OverlayCollapse: 'blob:overlay:collapse',
  OverlayExpand: 'blob:overlay:expand',
  OverlayToggle: 'blob:overlay:toggle',

  // ollama
  OllamaStatus: 'blob:ollama:status',
  OllamaListModels: 'blob:ollama:models:list',
  OllamaPull: 'blob:ollama:pull',
  OllamaPullCancel: 'blob:ollama:pull:cancel',
  OllamaChat: 'blob:ollama:chat',
  OllamaChatCancel: 'blob:ollama:chat:cancel',

  // windows (v0.2)
  DashboardShow: 'blob:dashboard:show',
  NotchMouseShape: 'blob:notch:mouse-shape',

  // embedded LLM engine (v0.2)
  LlmState: 'blob:llm:state',
  LlmModels: 'blob:llm:models',
  LlmGetReady: 'blob:llm:get-ready',
  LlmGetReadyCancel: 'blob:llm:get-ready:cancel',
  LlmLoadNow: 'blob:llm:load-now',
  LlmUnload: 'blob:llm:unload',
  LlmStatePush: 'blob:llm:state-push',
  DownloadProgressPush: 'blob:download:progress-push',

  // setup & health (v0.2)
  HealthGet: 'blob:health:get',
  HealthMicResult: 'blob:health:mic-result',
  HealthFix: 'blob:health:fix',

  // cloud AI (v0.3) — credentials never cross IPC as plaintext
  CloudSaveCredential: 'blob:cloud:credential:save',
  CloudRemoveCredential: 'blob:cloud:credential:remove',
  CloudCredentialStatus: 'blob:cloud:credential:status',
  CloudListModels: 'blob:cloud:models:list',
  CloudTestConnection: 'blob:cloud:test',

  // context (active window)
  ContextGet: 'blob:context:get',
  ContextRefresh: 'blob:context:refresh',
  ContextClear: 'blob:context:clear',

  // conversations (optional local persistence)
  ConversationSave: 'blob:conversation:save',
  ConversationLoad: 'blob:conversation:load',
  ConversationDelete: 'blob:conversation:delete',

  // state broadcasts main -> renderer
  CompanionStatePush: 'blob:state:companion',
  PullProgressPush: 'blob:state:pull-progress',
  ChatChunkPush: 'blob:state:chat-chunk',
  PauseChangedPush: 'blob:state:pause-changed',
  ContextChangedPush: 'blob:state:context-changed',
  SettingsChangedPush: 'blob:state:settings-changed',
  ModelsChangedPush: 'blob:state:models-changed'
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]
