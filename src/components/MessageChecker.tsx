import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardPaste,
  HelpCircle,
  Loader2,
  ShieldAlert,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { DEMO_MESSAGES } from '../data/demoMessages';
import { t } from '../i18n/translations';
import { analyzeMessageWithGroqApi } from '../services/groqClient';
import { speakWithPiperTts, stopSpeaking } from '../services/voiceService';
import type { DemoMessageItem, GroqMessageAnalysisResponse, RiskCategory, UILanguage } from '../types/analysis';

interface MessageCheckerProps {
  uiLang: UILanguage;
  onAnalysisComplete?: (result: GroqMessageAnalysisResponse) => void;
}

function getRiskStyle(risk: RiskCategory) {
  switch (risk) {
    case 'HIGH':
      return {
        bg: 'bg-rose-50 border-rose-200',
        badge: 'bg-rose-600 text-white',
        bar: 'bg-rose-600',
        Icon: ShieldAlert,
      };
    case 'MEDIUM':
      return {
        bg: 'bg-amber-50 border-amber-200',
        badge: 'bg-amber-600 text-white',
        bar: 'bg-amber-500',
        Icon: AlertTriangle,
      };
    case 'LOW':
      return {
        bg: 'bg-[#F4F7F4] border-[#C8DAC9]',
        badge: 'bg-[#4F6F52] text-white',
        bar: 'bg-[#4F6F52]',
        Icon: CheckCircle2,
      };
    default:
      return {
        bg: 'bg-slate-100 border-slate-300',
        badge: 'bg-slate-600 text-white',
        bar: 'bg-slate-500',
        Icon: HelpCircle,
      };
  }
}

export const MessageChecker: React.FC<MessageCheckerProps> = ({
  uiLang,
  onAnalysisComplete,
}) => {
  const [messageText, setMessageText] = useState('');
  const [result, setResult] = useState<GroqMessageAnalysisResponse | null>(null);
  const [invalidMessageError, setInvalidMessageError] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [speechError, setSpeechError] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [showDemoList, setShowDemoList] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);

  const runAnalysis = async (textToAnalyze: string) => {
    setErrorMsg(null);
    setSpeechError(null);
    setInvalidMessageError(null);
    setResult(null);
    setIsAnalyzing(true);
    try {
      const res = await analyzeMessageWithGroqApi(textToAnalyze, uiLang);
      if (!res.ok || !res.data) {
        if (res.code === 'INVALID_MESSAGE') {
          setInvalidMessageError(
            res.error ||
              'Invalid Message: Please paste an actual financial message, suspicious loan offer, payment notification, OTP request or potential scam message to analyse.'
          );
        } else {
          setErrorMsg(res.error || 'Groq AI analysis unavailable. Please check Settings.');
        }
        return;
      }
      setResult(res.data);
      onAnalysisComplete?.(res.data);
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handlePaste = async () => {
    try {
      if (navigator.clipboard?.readText) {
        const clip = await navigator.clipboard.readText();
        if (clip) setMessageText(clip);
      }
    } catch {
      // Clipboard permission denied; user can paste manually
    }
  };

  const handleClear = () => {
    setMessageText('');
    setResult(null);
    setInvalidMessageError(null);
    setErrorMsg(null);
    setSpeechError(null);
    stopSpeech();
  };

  const stopSpeech = () => {
    stopSpeaking();
    setIsSpeaking(false);
  };

  const speakResult = async () => {
    if (!result) return;
    if (isSpeaking) {
      stopSpeech();
      return;
    }

    const parts = [
      `${t(uiLang, 'res_risk_level')}: ${result.risk_level}.`,
      result.summary,
      ...result.recommended_actions,
    ];
    setSpeechError(null);
    setIsSpeaking(true);
    const res = await speakWithPiperTts(parts.join(' '), uiLang, () => setIsSpeaking(false));
    if (res.voiceUnavailable && res.fallbackMessage) {
      setIsSpeaking(false);
      setSpeechError(res.fallbackMessage);
    }
  };

  const riskStyle = result ? getRiskStyle(result.risk_level) : null;

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(0,0,0,0.04)] p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-slate-900">{t(uiLang, 'msg_heading')}</h2>
            <p className="text-sm text-slate-600 mt-0.5">{t(uiLang, 'msg_subheading')}</p>
          </div>
          <button
            type="button"
            onClick={() => setShowDemoList((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#C8DAC9] bg-[#EEF3EE] text-[#3A5A40] text-xs sm:text-sm font-semibold hover:bg-[#E4EDE5] transition cursor-pointer self-start"
          >
            <Sparkles className="w-4 h-4" />
            {t(uiLang, 'btn_try_demo')}
          </button>
        </div>

        {showDemoList && (
          <div className="p-3.5 bg-[#F8FAF9] border border-slate-200 rounded-xl">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 mb-2.5">
              Select a Synthetic Demo Message (Analyzed Live via Mosamukta AI)
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {DEMO_MESSAGES.map((demo: DemoMessageItem) => (
                <button
                  key={demo.id}
                  type="button"
                  onClick={() => {
                    setMessageText(demo.text);
                    setShowDemoList(false);
                    void runAnalysis(demo.text);
                  }}
                  className="text-left p-2.5 rounded-lg border border-slate-200 bg-white hover:border-[#4F6F52] hover:bg-[#F4F7F4] transition cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800">{t(uiLang, demo.titleKey)}</span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                      {demo.languageLabel}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-1 line-clamp-1">{demo.text}</p>
                </button>
              ))}
            </div>
          </div>
        )}

        <textarea
          value={messageText}
          onChange={(e) => setMessageText(e.target.value)}
          rows={5}
          placeholder={t(uiLang, 'msg_placeholder')}
          aria-label={t(uiLang, 'msg_heading')}
          className="w-full rounded-xl border border-slate-300 bg-[#F8FAF9] p-4 text-sm sm:text-base text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-[#4F6F52] focus:ring-2 focus:ring-[#4F6F52]/20 outline-none transition resize-y"
        />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePaste}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs sm:text-sm font-medium hover:bg-slate-50 transition cursor-pointer"
            >
              <ClipboardPaste className="w-4 h-4" />
              {t(uiLang, 'btn_paste')}
            </button>
            <button
              type="button"
              onClick={handleClear}
              disabled={!messageText && !result && !errorMsg}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs sm:text-sm font-medium hover:bg-slate-50 disabled:opacity-40 transition cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
              {t(uiLang, 'btn_clear')}
            </button>
          </div>

          <button
            type="button"
            onClick={() => void runAnalysis(messageText)}
            disabled={isAnalyzing || !messageText.trim()}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-[#4F6F52] hover:bg-[#3A5A40] text-white font-bold text-sm sm:text-base shadow-xs disabled:opacity-50 transition cursor-pointer"
          >
            {isAnalyzing ? <Loader2 className="w-5 h-5 animate-spin" /> : <ShieldAlert className="w-5 h-5" />}
            {isAnalyzing ? 'Analyzing...' : t(uiLang, 'btn_check_message')}
          </button>
        </div>
      </div>

      {invalidMessageError && (
        <div
          role="alert"
          className="rounded-2xl border border-amber-300 bg-amber-50 p-4 sm:p-5 text-sm text-amber-950 flex items-start gap-3"
        >
          <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-bold">Invalid Message</p>
            <p>{invalidMessageError.replace(/^Invalid Message:\s*/i, '')}</p>
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">
          <strong>Analysis Unavailable:</strong> {errorMsg}
        </div>
      )}

      {speechError && (
        <div role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
          <strong>Speech unavailable:</strong> {speechError}
        </div>
      )}

      {result && riskStyle && (
        <div className={`rounded-2xl border p-5 sm:p-6 shadow-xs space-y-5 ${riskStyle.bg}`}>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className={`p-2.5 rounded-xl ${riskStyle.badge}`}>
                <riskStyle.Icon className="w-6 h-6" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-600">
                    {t(uiLang, 'res_risk_level')}:
                  </span>
                  <span className={`px-3 py-0.5 rounded-full text-xs sm:text-sm font-bold ${riskStyle.badge}`}>
                    {result.risk_level}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1.5 text-xs sm:text-sm text-slate-700">
                  <span>
                    <strong>{t(uiLang, 'res_detected_lang')}:</strong> {result.language}
                  </span>
                  <span className="inline-flex items-center gap-1 text-[#3A5A40] font-semibold">
                    <Sparkles className="w-3.5 h-3.5" />
                    Mosamukta AI
                  </span>
                </div>
              </div>
            </div>

            {typeof window !== 'undefined' && 'speechSynthesis' in window && (
              <button
                type="button"
                onClick={speakResult}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-slate-300 text-slate-800 text-xs sm:text-sm font-semibold hover:bg-slate-50 transition cursor-pointer self-start"
              >
                {isSpeaking ? <VolumeX className="w-4 h-4 text-rose-600" /> : <Volume2 className="w-4 h-4 text-[#4F6F52]" />}
                {isSpeaking ? t(uiLang, 'btn_stop_speak') : t(uiLang, 'btn_speak')}
              </button>
            )}
          </div>

          {/* Indicative Risk Score */}
          <div className="bg-white/95 rounded-xl p-4 border border-slate-200/80">
            <div className="flex items-center justify-between text-xs sm:text-sm font-semibold text-slate-800 mb-1.5">
              <span>Indicative AI Risk Score</span>
              <span>{result.risk_score} / 100</span>
            </div>
            <div className="w-full h-2.5 bg-slate-200 rounded-full overflow-hidden">
              <div className={`h-full rounded-full transition-all ${riskStyle.bar}`} style={{ width: `${result.risk_score}%` }} />
            </div>
            <p className="text-[11px] text-slate-500 mt-1.5">
              Indicative AI assessment only — not a calibrated statistical probability of fraud.
            </p>
          </div>

          {/* Summary & Reasoning */}
          <div className="bg-white/95 rounded-xl p-4 border border-slate-200/80 space-y-2">
            <h3 className="text-sm font-bold text-slate-900">AI Assessment Summary</h3>
            <p className="text-sm text-slate-700">{result.summary}</p>
            {result.reasoning.length > 0 && (
              <ul className="space-y-1 text-xs sm:text-sm text-slate-600 list-disc pl-5 pt-1">
                {result.reasoning.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            )}
          </div>

          {/* Threats & Suspicious Phrases */}
          {(result.detected_threats.length > 0 || result.suspicious_phrases.length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-white/95 rounded-xl p-4 border border-slate-200/80">
                <h3 className="text-sm font-bold text-slate-900 mb-2">Detected Threats</h3>
                <ul className="space-y-1 text-sm text-slate-700 list-disc pl-4">
                  {result.detected_threats.map((th, i) => (
                    <li key={i}>{th}</li>
                  ))}
                </ul>
              </div>
              <div className="bg-white/95 rounded-xl p-4 border border-slate-200/80">
                <h3 className="text-sm font-bold text-slate-900 mb-2">Suspicious Phrases</h3>
                <div className="flex flex-wrap gap-1.5">
                  {result.suspicious_phrases.map((p, i) => (
                    <span key={i} className="text-xs font-mono bg-rose-100 text-rose-800 px-2 py-0.5 rounded">
                      “{p}”
                    </span>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Recommended Actions */}
          {result.recommended_actions.length > 0 && (
            <div className="bg-white/95 rounded-xl p-4 border border-slate-200/80">
              <h3 className="text-sm font-bold text-slate-900 mb-2">{t(uiLang, 'res_what_to_do')}</h3>
              <ul className="space-y-1.5 text-sm text-slate-700 list-disc pl-5">
                {result.recommended_actions.map((act, i) => (
                  <li key={i}>{act}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Limitations */}
          <div className="text-xs text-slate-600 bg-white/70 rounded-xl p-3 border border-slate-200/70">
            <strong>Limitations:</strong> {result.limitations.join(' • ')}
          </div>
        </div>
      )}
    </div>
  );
};
