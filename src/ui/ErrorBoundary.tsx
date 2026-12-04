import { Component, type ErrorInfo, type ReactNode } from "react";
import { t } from "../i18n";
import { getRecoverableDiagnosticsSession } from "../input/diagnosticsSessionStore";
import { encodeWav } from "../input/wav";

export interface ErrorBoundaryProps {
  scope: "app" | "section";
  resetKey?: string;
  onNavigateHome?: () => void;
  children: ReactNode;
}

export interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  componentStack: string;
}

function downloadRecoveredWav(samples: Float32Array, sampleRate: number) {
  const wav = encodeWav(samples, sampleRate);
  const copy = new Uint8Array(wav.byteLength);
  copy.set(wav);
  const blob = new Blob([copy.buffer], { type: "audio/wav" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `piano-lab-recovered-${Date.now()}.wav`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * React ErrorBoundary that surfaces exact diagnostic details and recovery actions
 * (including downloading recoverable acoustic recordings) without silently hiding errors.
 */
export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = {
    hasError: false,
    error: null,
    componentStack: "",
  };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      error: error instanceof Error ? error : new Error(String(error)),
      componentStack: "",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(
      `[Piano Lab ErrorBoundary:${this.props.scope}]`,
      error,
      info.componentStack,
    );
    this.setState({
      componentStack: info.componentStack ?? "",
    });
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (
      this.state.hasError &&
      this.props.resetKey !== undefined &&
      this.props.resetKey !== prevProps.resetKey
    ) {
      this.reset();
    }
  }

  reset = (): void => {
    this.setState({
      hasError: false,
      error: null,
      componentStack: "",
    });
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const recoverable = getRecoverableDiagnosticsSession();
    const audioToRecover =
      recoverable.benchAudio ?? recoverable.liveRecording;
    const message =
      this.state.error?.message?.trim() || t("Bilinmeyen çalışma hatası");

    return (
      <section
        className="card error-boundary-card"
        role="alert"
        data-testid={`error-boundary-${this.props.scope}`}
      >
        <span className="eyebrow">{t("KURTARMA ARAYÜZÜ")}</span>
        <h2>
          {this.props.scope === "app"
            ? t("Uygulama beklenmeyen bir hatayla karşılaştı")
            : t("Bu görünümde beklenmeyen bir hata oluştu")}
        </h2>
        <p className="feedback error">{message}</p>
        {this.props.scope === "section" && (
          <p className="small">
            {t(
              "Öğrenme ilerlemen tarayıcıda korunur. Görünümü yeniden yükleyebilir veya başka bir sayfaya geçebilirsin.",
            )}
          </p>
        )}
        <div className="toolbar">
          <button type="button" className="primary" onClick={this.reset}>
            {t("Görünümü yeniden yükle")}
          </button>
          {this.props.onNavigateHome && (
            <button
              type="button"
              onClick={() => {
                this.reset();
                this.props.onNavigateHome?.();
              }}
            >
              {t("Ana sayfaya dön")}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              window.location.reload();
            }}
          >
            {t("Sayfayı yenile")}
          </button>
          {audioToRecover && audioToRecover.samples.length > 0 && (
            <button
              type="button"
              onClick={() =>
                downloadRecoveredWav(
                  audioToRecover.samples,
                  audioToRecover.sampleRate,
                )
              }
            >
              {t("Son kaydı WAV olarak indir")}
            </button>
          )}
        </div>
        {(this.state.error?.stack || this.state.componentStack) && (
          <details className="error-boundary-details">
            <summary>{t("Teknik hata ayrıntıları")}</summary>
            <pre>
              {[this.state.error?.stack, this.state.componentStack]
                .filter(Boolean)
                .join("\n")}
            </pre>
          </details>
        )}
      </section>
    );
  }
}
