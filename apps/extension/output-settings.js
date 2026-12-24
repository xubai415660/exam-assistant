// 从旧版通道兼容读取设置。支持多显示通道同时生效（如通道 C + 通道 D）。
globalThis.examOutputSettings ??= (() => {
  const phoneUrl = "http://127.0.0.1:18765/answer";
  const macUrl = "http://127.0.0.1:18766/answer";
  const keys = ["resultOutput", "outputChannel", "alsoPushWebhook", "webhookUrl"];
  const validChannels = ["badge", "page", "bookmark"];

  function normalizeChannels(raw, fallback) {
    const defaultChannel = validChannels.includes(fallback) ? fallback : "badge";
    if (Array.isArray(raw)) {
      const unique = [];
      for (const ch of raw) {
        if (validChannels.includes(ch) && !unique.includes(ch)) unique.push(ch);
      }
      return unique.length ? unique : [defaultChannel];
    }
    return [defaultChannel];
  }

  function read(stored = {}) {
    const existingDisplay = stored.outputChannel === "badge" || stored.outputChannel === "page";
    const existingPush = !existingDisplay || stored.alsoPushWebhook === true;
    const existingUrl = typeof stored.webhookUrl === "string" ? stored.webhookUrl.trim() : "";
    const migratedMac = existingPush && Boolean(stored.outputChannel || stored.alsoPushWebhook) &&
      (!existingUrl || existingUrl === phoneUrl);
    const config = stored.resultOutput;
    const legacyChannel = validChannels.includes(config?.displayChannel)
      ? config.displayChannel
      : (stored.outputChannel === "page" ? "page" : "badge");
    const displayChannels = normalizeChannels(config?.displayChannels, legacyChannel);
    return {
      displayInExtension: typeof config?.displayInExtension === "boolean" ? config.displayInExtension : existingDisplay,
      pushToPhone: typeof config?.pushToPhone === "boolean" ? config.pushToPhone : existingPush,
      pushToMac: typeof config?.pushToMac === "boolean" ? config.pushToMac : migratedMac,
      displayChannels,
      displayChannel: displayChannels[0] || legacyChannel
    };
  }

  function hasChannel(output, channel) {
    return Boolean(output?.displayInExtension && Array.isArray(output.displayChannels) && output.displayChannels.includes(channel));
  }

  return { keys, validChannels, read, hasChannel, phoneUrl, macUrl };
})();
