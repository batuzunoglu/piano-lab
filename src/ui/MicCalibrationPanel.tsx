import { t, useLocale } from "../i18n";
import {
  DEFAULT_A4_HZ,
  MAX_A4_HZ,
  MAX_THRESHOLD_RMS,
  MIN_A4_HZ,
  MIN_THRESHOLD_RMS,
  type AmbientEnvironment,
  type AudioInputDevice,
  type InputQuality,
  type MicCalibration,
} from "../input/calibration";
import type { EngineLifecycleState } from "../input/microphone";
import type { PolyphonicEngineKind } from "../input/polyphony";
import type { AcousticRecognitionConfig } from "../input/recognitionConfig";

export const QUALITY_LABEL: Record<InputQuality, string> = {
  good: "İyi sinyal",
  "too-quiet": "Çok kısık",
  clipping: "Kırpılıyor",
  noisy: "Gürültülü",
  silent: "Ses bekleniyor",
  blocked: "Uygulama sesi",
};

const ENVIRONMENT_LABEL: Record<AmbientEnvironment, string> = {
  quiet: "Sessiz ortam",
  moderate: "Orta gürültülü ortam",
  noisy: "Gürültülü ortam",
};

export function MicCalibrationPanel({
  calibration,
  devices,
  calibrating,
  ambientEnvironment,
  micOn,
  level,
  clipping,
  inputQuality,
  onSelectDevice,
  onRefreshDevices,
  onRunAmbientCalibration,
  onUpdateThreshold,
  onUpdateA4Hz,
  onResetCalibration,
  polyphonicExperimental = false,
  onTogglePolyphonic,
  polyphonicEngine = "dsp-harmonic-salience",
  activePolyphonicEngine = "dsp-harmonic-salience",
  engineState = "idle",
  fallbackReason = null,
  allowPitchPlease = import.meta.env.DEV,
  onSelectPolyphonicEngine,
  recognitionConfig,
  onUpdateRecognitionConfig,
}: {
  calibration: MicCalibration;
  devices: AudioInputDevice[];
  calibrating: boolean;
  ambientEnvironment: AmbientEnvironment | null;
  micOn: boolean;
  level: number;
  clipping: boolean;
  inputQuality: InputQuality;
  onSelectDevice: (deviceId: string | null) => void;
  onRefreshDevices: () => void;
  onRunAmbientCalibration: () => void;
  onUpdateThreshold: (thresholdRms: number) => void;
  onUpdateA4Hz: (a4Hz: number) => void;
  onResetCalibration: () => void;
  polyphonicExperimental?: boolean;
  onTogglePolyphonic?: (enabled: boolean) => void;
  polyphonicEngine?: PolyphonicEngineKind;
  activePolyphonicEngine?: PolyphonicEngineKind;
  engineState?: EngineLifecycleState;
  fallbackReason?: string | null;
  allowPitchPlease?: boolean;
  onSelectPolyphonicEngine?: (engine: PolyphonicEngineKind) => void;
  recognitionConfig?: AcousticRecognitionConfig;
  onUpdateRecognitionConfig?: (patch: Partial<AcousticRecognitionConfig>) => void;
}) {
  useLocale();

  return (
    <section
      className="mic-calibration"
      aria-label={t("Mikrofon kalibrasyonu ve ayarları")}
    >
      <div className="mic-cal-header">
        <div>
          <strong>{t("Mikrofon kalibrasyonu")}</strong>
          <small>
            {t("Ayarlar bu cihazda saklanır; ses sunucuya gönderilmez.")}
          </small>
        </div>
        <button type="button" onClick={onResetCalibration}>
          {t("Kalibrasyonu sıfırla")}
        </button>
      </div>

      <div className="mic-cal-grid">
        <div className="mic-cal-field">
          <label htmlFor="mic-device-select">{t("Mikrofon cihazı")}</label>
          <div className="mic-cal-row">
            <select
              id="mic-device-select"
              aria-label={t("Mikrofon cihazı")}
              value={calibration.deviceId ?? ""}
              onChange={(e) => onSelectDevice(e.target.value || null)}
            >
              <option value="">{t("Varsayılan sistem mikrofonu")}</option>
              {devices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label={t("Cihazları yenile")}
              onClick={onRefreshDevices}
            >
              {t("↻ Yenile")}
            </button>
          </div>
        </div>

        <div className="mic-cal-field">
          <label htmlFor="a4-tuning-input">{t("A4 akort referansı (Hz)")}</label>
          <div className="mic-cal-row">
            <input
              id="a4-tuning-input"
              aria-label={t("A4 akort referansı")}
              type="number"
              min={MIN_A4_HZ}
              max={MAX_A4_HZ}
              step={0.5}
              value={calibration.a4Hz}
              onChange={(e) => {
                const val = Number(e.target.value);
                if (Number.isFinite(val)) onUpdateA4Hz(val);
              }}
            />
            <button
              type="button"
              onClick={() => onUpdateA4Hz(DEFAULT_A4_HZ)}
              disabled={calibration.a4Hz === DEFAULT_A4_HZ}
            >
              {t("440 Hz")}
            </button>
          </div>
          <input
            aria-label={t("A4 akort kaydırıcısı")}
            type="range"
            min={MIN_A4_HZ}
            max={MAX_A4_HZ}
            step={0.5}
            value={calibration.a4Hz}
            onChange={(e) => onUpdateA4Hz(Number(e.target.value))}
          />
        </div>

        <div className="mic-cal-field">
          <span>{t("Ortam gürültüsü kalibrasyonu")}</span>
          <div className="mic-cal-row">
            <button
              type="button"
              className="primary"
              disabled={calibrating}
              onClick={onRunAmbientCalibration}
            >
              {calibrating
                ? t("Ortam ölçülüyor…")
                : t("Ortam gürültüsünü ölç")}
            </button>
            <span className="pill">
              {ambientEnvironment
                ? t(ENVIRONMENT_LABEL[ambientEnvironment])
                : t("Zemin: {0}", calibration.noiseFloorRms.toFixed(4))}
            </span>
          </div>
          <small>
            {t(
              "Ölçüm sırasında 1–2 saniye sessiz kalın; eşik oda gürültüsüne göre ayarlanır.",
            )}
          </small>
        </div>

        <div className="mic-cal-field">
          <label htmlFor="mic-threshold-range">
            {t("Algılama eşiği · {0}", calibration.thresholdRms.toFixed(4))}
          </label>
          <input
            id="mic-threshold-range"
            aria-label={t("Algılama eşiği")}
            type="range"
            min={MIN_THRESHOLD_RMS}
            max={MAX_THRESHOLD_RMS}
            step={0.001}
            value={calibration.thresholdRms}
            onChange={(e) => onUpdateThreshold(Number(e.target.value))}
          />
          <div className="mic-cal-meter-row">
            <meter
              aria-label={t("Kalibrasyon giriş seviyesi")}
              min={0}
              max={0.2}
              low={calibration.thresholdRms}
              high={0.14}
              optimum={0.05}
              value={micOn ? level : 0}
            />
            <span className={`pill ${clipping ? "warn" : ""}`}>
              {micOn
                ? t(QUALITY_LABEL[clipping ? "clipping" : inputQuality])
                : t("Mikrofon kapalı")}
            </span>
          </div>
        </div>
      </div>

      {onTogglePolyphonic && (
        <div className="mic-experimental-box">
          <label className="check">
            <input
              type="checkbox"
              checked={polyphonicExperimental}
              onChange={(e) => onTogglePolyphonic(e.target.checked)}
            />
            {t("Deneysel akustik akor algılama (beta)")}
          </label>
          {polyphonicExperimental &&
            (allowPitchPlease || polyphonicEngine === "pitchplease-piano") &&
            onSelectPolyphonicEngine && (
            <label className="mic-cal-field">
              <span>{t("Çoklu nota motoru")}</span>
              <select
                aria-label={t("Çoklu nota motoru")}
                value={polyphonicEngine}
                onChange={(e) =>
                  onSelectPolyphonicEngine(e.target.value as PolyphonicEngineKind)
                }
              >
                <option value="dsp-harmonic-salience">
                  {t("Yerleşik DSP · varsayılan deneysel (düşük CPU)")}
                </option>
                {allowPitchPlease ? (
                  <option value="pitchplease-piano">
                    {t("PitchPlease · piyano modeli (isteğe bağlı, yerel)")}
                  </option>
                ) : (
                  <option value="pitchplease-piano" disabled>
                    {t("PitchPlease · üretim derlemesinde devre dışı")}
                  </option>
                )}
              </select>
              {polyphonicEngine !== activePolyphonicEngine && (
                <small className="error">
                  {t(
                    "Aktif motor: {0} ({1})",
                    activePolyphonicEngine,
                    fallbackReason
                      ? t(fallbackReason)
                      : engineState === "initializing"
                        ? t("hazırlanıyor")
                        : t("yedek"),
                  )}
                </small>
              )}
            </label>
          )}
          <small>
            {t(
              "Varsayılan değildir. Çoklu nota tahmini oda yankısına ve piyanoya göre değişir; kesin akor doğrulaması için MIDI kullanın.",
            )}
          </small>
          {recognitionConfig && onUpdateRecognitionConfig && (
            <label className="check" style={{ marginTop: "0.45rem" }}>
              <input
                type="checkbox"
                checked={recognitionConfig.metronomeMuteMs === 0}
                onChange={(e) =>
                  onUpdateRecognitionConfig({
                    metronomeMuteMs: e.target.checked ? 0 : 55,
                  })
                }
              />
              {t("Kulaklık modu (metronom mikrofonu engellemesin)")}
            </label>
          )}
        </div>
      )}

      <details className="mic-guidance">
        <summary>{t("Akustik piyano mikrofon kurulum rehberi")}</summary>
        <ul>
          <li>
            {t(
              "Bilgisayarı veya mikrofonu piyanodan 40–80 cm uzağa koyun; doğrudan kasa titreşimi bas notaları bozabilir.",
            )}
          </li>
          <li>
            {t(
              "Referans kaydı veya metronom kullanırken kulaklık takın; hoparlör sesi algılamayı geciktirebilir.",
            )}
          </li>
          <li>
            {t(
              "Oda gürültüsü değiştiğinde kalibrasyonu yenileyin ve mikrofon modunda notaları tek tek çalın.",
            )}
          </li>
          <li>
            {t(
              "Yüksek ses bozulması (kırpılma) uyarısı görürseniz mikrofondan biraz uzaklaşın.",
            )}
          </li>
        </ul>
      </details>
    </section>
  );
}
