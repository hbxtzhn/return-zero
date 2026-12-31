import { providerFor } from "./provider-registry.js";

export const PDF_TRANSCRIPTION_HELP = "Uses a vision model to turn PDF pages into searchable Markdown.";

export function pdfTranscriptionCapability(settings) {
  const preset = providerFor(settings?.preset);
  const configuredModel = String(settings?.transcribe_model || preset.transcribe_model || "").trim();
  return configuredModel
      ? { available: true, status: "available", model: configuredModel, reason: "" }
      : { available: false, status: "model_required", model: "", reason: "Choose a PDF transcription model in Model settings." };
}

export async function detectPdfTranscriptionCapability(settings) {
  return pdfTranscriptionCapability(settings);
}
