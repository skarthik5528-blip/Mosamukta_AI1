import React, { useEffect, useRef, useState } from 'react';
import {
  Bot,
  Camera,
  Check,
  Copy,
  Edit3,
  FileText,
  Image as ImageIcon,
  Loader2,
  MessageSquarePlus,
  Mic,
  MicOff,
  Paperclip,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  User,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { extractDocumentText, formatFileSize, type ExtractedDocument } from '../services/documentExtractor';
import { sendChatMessageToGroqApi, type ChatTurn } from '../services/groqClient';
import { detectSpeechLanguage, speakWithPiperTts, stopSpeaking } from '../services/voiceService';
import type { UILanguage } from '../types/analysis';
import { CameraCaptureModal } from './CameraCaptureModal';
import { MarkdownRenderer } from './MarkdownRenderer';

interface AiAssistantPageProps {
  uiLang?: UILanguage;
}

interface AttachedImage {
  name: string;
  dataUrl: string;
}

interface ChatUiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  imageUrl?: string;
  documentLabel?: string;
}

interface ConversationSession {
  id: string;
  title: string;
  messages: ChatUiMessage[];
  updatedAt: string;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const SUGGESTED_PROMPTS = [
  'How do I identify a fake loan app?',
  'How can I protect my UPI account?',
  'What should I do if someone asks for my OTP?',
  'How do I identify a phishing website?',
  'Explain how Mosamukta AI works.',
];

const SPEECH_LANG_MAP: Record<UILanguage, string> = {
  en: 'en-IN',
  kn: 'kn-IN',
  hi: 'hi-IN',
  te: 'te-IN',
  ta: 'ta-IN',
};

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

function formatTime(): string {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function createEmptyConversation(): ConversationSession {
  return {
    id: `conv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: 'New Chat',
    messages: [],
    updatedAt: formatTime(),
  };
}

export const AiAssistantPage: React.FC<AiAssistantPageProps> = ({
  uiLang = 'en',
}) => {
  const [conversations, setConversations] = useState<ConversationSession[]>(() => [
    createEmptyConversation(),
  ]);
  const [activeId, setActiveId] = useState<string>(() => conversations[0].id);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  const [inputText, setInputText] = useState('');
  const [attachedImage, setAttachedImage] = useState<AttachedImage | null>(null);
  const [attachedDoc, setAttachedDoc] = useState<ExtractedDocument | null>(null);
  const [showAttachMenu, setShowAttachMenu] = useState(false);
  const [showCameraModal, setShowCameraModal] = useState(false);
  const [isExtractingDoc, setIsExtractingDoc] = useState(false);

  const [voiceLang, setVoiceLang] = useState<UILanguage>(uiLang);
  const [isListening, setIsListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const lastInputWasVoiceRef = useRef(false);

  const [isSending, setIsSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [lastRequestPayload, setLastRequestPayload] = useState<{
    text: string;
    image?: AttachedImage | null;
    doc?: ExtractedDocument | null;
  } | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const docInputRef = useRef<HTMLInputElement | null>(null);

  const activeConv = conversations.find((c) => c.id === activeId) || conversations[0];

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [activeConv?.messages.length, isSending]);

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 150)}px`;
    }
  }, [inputText]);

  useEffect(() => {
    setVoiceLang(uiLang);
  }, [uiLang]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
      abortControllerRef.current?.abort();
      stopSpeaking();
    };
  }, []);

  const updateActiveMessages = (updater: (prev: ChatUiMessage[]) => ChatUiMessage[], newTitle?: string) => {
    setConversations((prev) =>
      prev.map((c) => {
        if (c.id !== activeConv.id) return c;
        const nextMsgs = updater(c.messages);
        return {
          ...c,
          title: newTitle ?? c.title,
          messages: nextMsgs,
          updatedAt: formatTime(),
        };
      })
    );
  };

  const handleNewChat = () => {
    const next = createEmptyConversation();
    setConversations((prev) => [next, ...prev]);
    setActiveId(next.id);
    setErrorMsg(null);
    setConfirmClear(false);
  };

  const handleDeleteConversation = (id: string) => {
    setConversations((prev) => {
      const remaining = prev.filter((c) => c.id !== id);
      if (remaining.length === 0) {
        const fresh = createEmptyConversation();
        setActiveId(fresh.id);
        return [fresh];
      }
      if (activeId === id) {
        setActiveId(remaining[0].id);
      }
      return remaining;
    });
  };

  const handleClearConfirmed = () => {
    updateActiveMessages(() => [], 'New Chat');
    setConfirmClear(false);
    setErrorMsg(null);
  };

  const handleImageFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    setShowAttachMenu(false);
    if (!file) return;

    setErrorMsg(null);
    if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
      setErrorMsg('Unsupported image format. Please upload PNG, JPG, JPEG, or WEBP.');
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setErrorMsg('Image exceeds 4 MB size limit.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setAttachedImage({ name: file.name, dataUrl: reader.result });
      }
    };
    reader.readAsDataURL(file);
  };

  const handleDocFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    setShowAttachMenu(false);
    if (!file) return;

    setErrorMsg(null);
    setIsExtractingDoc(true);
    try {
      const extracted = await extractDocumentText(file, uiLang);
      setAttachedDoc(extracted);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to extract document text.');
    } finally {
      setIsExtractingDoc(false);
    }
  };

  const handleToggleVoice = () => {
    setVoiceError(null);
    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRec) {
      setVoiceError('Speech recognition is not supported in this browser. Try Chrome or Edge, or type your question.');
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = SPEECH_LANG_MAP[voiceLang] || 'en-IN';
      rec.interimResults = false;
      rec.continuous = false;

      rec.onresult = (event) => {
        const transcript = event.results?.[0]?.[0]?.transcript || '';
        if (transcript) {
          lastInputWasVoiceRef.current = true;
          setInputText((prev) => (prev ? `${prev} ${transcript}` : transcript));
        }
      };
      rec.onerror = (ev) => {
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          setVoiceError('Microphone permission was denied. Please allow mic access or type your message.');
        } else {
          setVoiceError(`Voice recognition error (${ev.error || 'unknown'}). Please try again.`);
        }
        setIsListening(false);
      };
      rec.onend = () => {
        setIsListening(false);
      };

      recognitionRef.current = rec;
      setIsListening(true);
      rec.start();
    } catch {
      setVoiceError('Unable to start microphone input.');
      setIsListening(false);
    }
  };

  const handleToggleSpeak = async (msgId: string, content: string, langOverride?: UILanguage) => {
    setVoiceError(null);
    if (speakingMsgId === msgId) {
      stopSpeaking();
      setSpeakingMsgId(null);
      return;
    }
    setSpeakingMsgId(msgId);
    const res = await speakWithPiperTts(content, langOverride || voiceLang, () =>
      setSpeakingMsgId(null)
    );
    if (res.voiceUnavailable && res.fallbackMessage) {
      setSpeakingMsgId(null);
      setVoiceError(res.fallbackMessage);
    }
  };

  const handleSend = async (
    overrideText?: string,
    isRetry = false,
    retryPayload?: { text: string; image?: AttachedImage | null; doc?: ExtractedDocument | null }
  ) => {
    const text = (retryPayload ? retryPayload.text : overrideText ?? inputText).trim();
    const imgToSend = retryPayload ? retryPayload.image : attachedImage;
    const docToSend = retryPayload ? retryPayload.doc : attachedDoc;

    if ((!text && !imgToSend && !docToSend) || isSending) return;

    const effectiveLang = detectSpeechLanguage(text, voiceLang);
    if (effectiveLang !== voiceLang) {
      setVoiceLang(effectiveLang);
    }
    const shouldAutoSpeak = lastInputWasVoiceRef.current;
    lastInputWasVoiceRef.current = false;

    setErrorMsg(null);
    setShowAttachMenu(false);

    const historyForApi: ChatTurn[] = activeConv.messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    if (!isRetry) {
      const userContent =
        text ||
        (imgToSend
          ? `Uploaded image: ${imgToSend.name}`
          : `Uploaded document: ${docToSend?.fileName}`);
      const autoTitle =
        activeConv.messages.length === 0 ? userContent.slice(0, 34) : undefined;

      updateActiveMessages(
        (prev) => [
          ...prev,
          {
            id: `u-${Date.now()}`,
            role: 'user',
            content: userContent,
            timestamp: formatTime(),
            imageUrl: imgToSend?.dataUrl,
            documentLabel: docToSend
              ? `${docToSend.fileName} (${docToSend.fileType}, ${formatFileSize(docToSend.fileSizeBytes)})`
              : undefined,
          },
        ],
        autoTitle
      );

      setInputText('');
      setAttachedImage(null);
      setAttachedDoc(null);
    }

    setLastRequestPayload({ text, image: imgToSend, doc: docToSend });
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setIsSending(true);

    try {
      const res = await sendChatMessageToGroqApi({
        message: text,
        conversationHistory: historyForApi,
        imageDataUrl: imgToSend?.dataUrl,
        documentText: docToSend?.extractedText,
        documentName: docToSend?.fileName,
        uiLang: effectiveLang,
        signal: controller.signal,
      });

      if (!res.success || !res.reply) {
        if (res.code !== 'ABORTED') {
          setErrorMsg(res.error || 'AI Assistant is unavailable.');
        }
        return;
      }

      const replyId = `a-${Date.now()}`;
      updateActiveMessages((prev) => [
        ...prev,
        {
          id: replyId,
          role: 'assistant',
          content: res.reply!,
          timestamp: formatTime(),
        },
      ]);
      setLastRequestPayload(null);
      if (shouldAutoSpeak) {
        void handleToggleSpeak(replyId, res.reply, effectiveLang);
      }
    } finally {
      abortControllerRef.current = null;
      setIsSending(false);
    }
  };

  const handleStopGeneration = () => {
    abortControllerRef.current?.abort();
    setIsSending(false);
  };

  const handleRegenerateLast = () => {
    if (isSending || activeConv.messages.length === 0) return;
    const lastUserIdx = [...activeConv.messages].reverse().findIndex((m) => m.role === 'user');
    if (lastUserIdx === -1) return;
    const realIdx = activeConv.messages.length - 1 - lastUserIdx;
    const lastUserMsg = activeConv.messages[realIdx];
    const trimmedMsgs = activeConv.messages.slice(0, realIdx + 1);
    updateActiveMessages(() => trimmedMsgs);
    void handleSend(lastUserMsg.content, true, {
      text: lastUserMsg.content,
      image: lastUserMsg.imageUrl ? { name: 'image', dataUrl: lastUserMsg.imageUrl } : null,
    });
  };

  const handleCopyResponse = async (id: string, text: string) => {
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_1px_3px_rgba(0,0,0,0.04)] flex flex-col lg:flex-row min-h-[600px] lg:h-[calc(100vh-12rem)] overflow-hidden">
      {/* Left Session History Panel */}
      <div className="w-full lg:w-64 border-b lg:border-b-0 lg:border-r border-slate-200 bg-[#F8FAF9] flex flex-col shrink-0">
        <div className="p-3 border-b border-slate-200 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleNewChat}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-[#4F6F52] hover:bg-[#3A5A40] text-white text-xs font-semibold cursor-pointer transition"
          >
            <MessageSquarePlus className="w-4 h-4" />
            New Chat
          </button>
        </div>

        <div className="flex lg:flex-col gap-1.5 p-2.5 overflow-x-auto lg:overflow-y-auto flex-1">
          {conversations.map((conv) => {
            const isSel = conv.id === activeConv.id;
            return (
              <div
                key={conv.id}
                className={`group flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-xl text-xs cursor-pointer shrink-0 lg:shrink ${
                  isSel
                    ? 'bg-[#EEF3EE] text-[#2C4430] font-semibold border border-[#C8DAC9]'
                    : 'text-slate-600 hover:bg-white'
                }`}
                onClick={() => setActiveId(conv.id)}
              >
                {renamingId === conv.id ? (
                  <input
                    type="text"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onBlur={() => {
                      if (renameValue.trim()) {
                        setConversations((prev) =>
                          prev.map((c) => (c.id === conv.id ? { ...c, title: renameValue.trim() } : c))
                        );
                      }
                      setRenamingId(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        (e.target as HTMLInputElement).blur();
                      }
                    }}
                    autoFocus
                    className="w-full bg-white border border-slate-300 rounded px-1.5 py-0.5 text-xs outline-none"
                  />
                ) : (
                  <span className="truncate flex-1">{conv.title}</span>
                )}

                <div className="flex items-center gap-1 opacity-70 group-hover:opacity-100">
                  <button
                    type="button"
                    aria-label="Rename conversation"
                    onClick={(e) => {
                      e.stopPropagation();
                      setRenamingId(conv.id);
                      setRenameValue(conv.title);
                    }}
                    className="p-0.5 hover:text-slate-900"
                  >
                    <Edit3 className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    aria-label="Delete conversation"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteConversation(conv.id);
                    }}
                    className="p-0.5 hover:text-rose-600"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div className="px-3 py-2 border-t border-slate-200 text-[10px] text-slate-500 hidden lg:block">
          Session-only chat history (not permanently stored on server).
        </div>
      </div>

      {/* Main Chat Column */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Chat Header */}
        <div className="px-4 sm:px-5 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-white">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[#EEF3EE] text-[#3A5A40] flex items-center justify-center border border-[#C8DAC9]">
              <Bot className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-900">Mosamukta AI Assistant</h2>
              <p className="text-[11px] text-slate-500 flex items-center gap-1">
                <Sparkles className="w-3 h-3 text-[#4F6F52]" />
                Financial Safety, Loan Docs, Vision &amp; Scam Prevention
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {confirmClear ? (
              <div className="flex items-center gap-1.5 text-xs bg-rose-50 border border-rose-200 px-2.5 py-1 rounded-lg">
                <span className="text-rose-800 font-medium">Clear chat?</span>
                <button
                  type="button"
                  onClick={handleClearConfirmed}
                  className="font-bold text-rose-700 hover:underline cursor-pointer"
                >
                  Yes
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="text-slate-600 hover:underline cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={activeConv.messages.length === 0 || isSending}
                onClick={() => setConfirmClear(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear Conversation
              </button>
            )}
          </div>
        </div>

        {/* Independent Scrollable Conversation Area */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
          {activeConv.messages.length === 0 ? (
            <div className="max-w-2xl mx-auto py-6 text-center space-y-5">
              <div className="w-12 h-12 rounded-2xl bg-[#EEF3EE] text-[#3A5A40] flex items-center justify-center mx-auto border border-[#C8DAC9]">
                <Bot className="w-6 h-6" />
              </div>
              <div className="space-y-1.5">
                <h3 className="text-xl font-bold text-slate-900">Hello! How can I help you today?</h3>
                <p className="text-sm text-slate-600">
                  I&apos;m Mosamukta AI Assistant. Ask me anything about financial safety, suspicious loan offers, online scams, digital payments or how to protect yourself from fraud.
                </p>
              </div>

              <div className="flex flex-wrap justify-center gap-2 pt-1">
                {SUGGESTED_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={isSending}
                    onClick={() => void handleSend(prompt)}
                    className="text-xs sm:text-sm px-3.5 py-2 rounded-xl bg-[#F4F7F4] hover:bg-[#E4EDE5] border border-[#C8DAC9] text-[#2C4430] font-medium transition cursor-pointer"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            activeConv.messages.map((msg, idx) => {
              const isUser = msg.role === 'user';
              const isLastAssistant = !isUser && idx === activeConv.messages.length - 1;
              return (
                <div
                  key={msg.id}
                  className={`flex items-start gap-2.5 ${isUser ? 'justify-end' : 'justify-start'}`}
                >
                  {!isUser && (
                    <div className="w-8 h-8 rounded-full bg-[#EEF3EE] text-[#3A5A40] flex items-center justify-center shrink-0 border border-[#C8DAC9]">
                      <Bot className="w-4 h-4" />
                    </div>
                  )}

                  <div
                    className={`max-w-[85%] sm:max-w-[75%] rounded-2xl px-4 py-3 shadow-2xs ${
                      isUser
                        ? 'bg-[#4F6F52] text-white rounded-tr-xs'
                        : 'bg-[#F8FAF9] border border-slate-200 text-slate-800 rounded-tl-xs'
                    }`}
                  >
                    {msg.imageUrl && (
                      <img
                        src={msg.imageUrl}
                        alt="Attached preview"
                        className="max-h-48 rounded-lg mb-2 object-contain bg-black/10"
                      />
                    )}
                    {msg.documentLabel && (
                      <div className="text-[11px] px-2.5 py-1 rounded-lg bg-white/15 border border-white/25 mb-2 inline-flex items-center gap-1.5">
                        <FileText className="w-3.5 h-3.5" />
                        <span>{msg.documentLabel}</span>
                      </div>
                    )}

                    {isUser ? (
                      <p className="text-sm whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                    ) : (
                      <MarkdownRenderer content={msg.content} />
                    )}

                    <div className="flex items-center justify-between gap-3 mt-1.5">
                      <span
                        className={`text-[10px] ${
                          isUser ? 'text-white/75' : 'text-slate-400'
                        }`}
                      >
                        {msg.timestamp}
                      </span>

                      {!isUser && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleToggleSpeak(msg.id, msg.content)}
                            className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800 cursor-pointer"
                          >
                            {speakingMsgId === msg.id ? (
                              <>
                                <VolumeX className="w-3 h-3 text-rose-600" />
                                Stop
                              </>
                            ) : (
                              <>
                                <Volume2 className="w-3 h-3 text-[#4F6F52]" />
                                Speak
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => void handleCopyResponse(msg.id, msg.content)}
                            className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800 cursor-pointer"
                          >
                            {copiedId === msg.id ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-600" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                Copy
                              </>
                            )}
                          </button>

                          {isLastAssistant && !isSending && (
                            <button
                              type="button"
                              onClick={handleRegenerateLast}
                              className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800 cursor-pointer"
                            >
                              <RefreshCw className="w-3 h-3" />
                              Regenerate
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {isUser && (
                    <div className="w-8 h-8 rounded-full bg-slate-200 text-slate-700 flex items-center justify-center shrink-0">
                      <User className="w-4 h-4" />
                    </div>
                  )}
                </div>
              );
            })
          )}

          {isSending && (
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-full bg-[#EEF3EE] text-[#3A5A40] flex items-center justify-center border border-[#C8DAC9]">
                <Bot className="w-4 h-4" />
              </div>
              <div className="px-4 py-2.5 rounded-2xl bg-[#F8FAF9] border border-slate-200 text-xs text-slate-500 inline-flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#4F6F52]" />
                Mosamukta AI Assistant is thinking...
              </div>
            </div>
          )}

          {(errorMsg || voiceError) && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-900 flex flex-wrap items-center justify-between gap-2">
              <span>{errorMsg || voiceError}</span>
              {lastRequestPayload && (
                <button
                  type="button"
                  onClick={() => void handleSend(undefined, true, lastRequestPayload)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-rose-300 text-rose-800 font-semibold hover:bg-rose-100 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  Retry
                </button>
              )}
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Bottom-Fixed Message Composer */}
        <div className="p-3 sm:p-4 border-t border-slate-200 bg-[#F8FAF9]">
          {/* Attachment Previews */}
          {(attachedImage || attachedDoc || isExtractingDoc || isListening) && (
            <div className="flex flex-wrap items-center gap-2 mb-2.5">
              {isListening && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-100 text-rose-800 text-xs font-semibold">
                  <Mic className="w-3.5 h-3.5 animate-pulse" />
                  Listening ({SPEECH_LANG_MAP[voiceLang]})...
                </span>
              )}
              {isExtractingDoc && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#EEF3EE] text-[#2C4430] text-xs font-semibold">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Extracting document text...
                </span>
              )}
              {attachedImage && (
                <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-xl bg-white border border-slate-200 text-xs">
                  <img
                    src={attachedImage.dataUrl}
                    alt={attachedImage.name}
                    className="w-7 h-7 rounded object-cover"
                  />
                  <span className="max-w-[140px] truncate font-medium text-slate-700">
                    {attachedImage.name}
                  </span>
                  <button
                    type="button"
                    aria-label="Remove attached image"
                    onClick={() => setAttachedImage(null)}
                    className="text-slate-400 hover:text-rose-600 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              {attachedDoc && (
                <div className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 text-xs">
                  <FileText className="w-4 h-4 text-[#4F6F52]" />
                  <span className="font-medium text-slate-700">
                    {attachedDoc.fileName} ({attachedDoc.fileType} •{' '}
                    {formatFileSize(attachedDoc.fileSizeBytes)})
                  </span>
                  <button
                    type="button"
                    aria-label="Remove attached document"
                    onClick={() => setAttachedDoc(null)}
                    className="text-slate-400 hover:text-rose-600 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Hidden File Inputs */}
          <input
            ref={imageInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={handleImageFileSelected}
            className="hidden"
          />
          <input
            ref={docInputRef}
            type="file"
            accept=".pdf,.docx,.txt,application/pdf,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            onChange={(e) => void handleDocFileSelected(e)}
            className="hidden"
          />

          <div className="relative flex items-end gap-2 rounded-2xl border border-slate-300 bg-white px-3 py-2 shadow-2xs focus-within:border-[#4F6F52]">
            {/* Attachment (+) Button & Menu */}
            <div className="relative">
              <button
                type="button"
                aria-label="Attach file"
                onClick={() => setShowAttachMenu((v) => !v)}
                className="p-2 rounded-xl text-slate-600 hover:bg-slate-100 hover:text-[#3A5A40] cursor-pointer"
              >
                <Paperclip className="w-4 h-4" />
              </button>

              {showAttachMenu && (
                <div className="absolute bottom-11 left-0 z-30 w-48 rounded-xl bg-white border border-slate-200 shadow-lg py-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => imageInputRef.current?.click()}
                    className="w-full px-3 py-2 text-left flex items-center gap-2 hover:bg-[#F4F7F4] text-slate-700 cursor-pointer"
                  >
                    <ImageIcon className="w-4 h-4 text-[#4F6F52]" />
                    Upload Image
                  </button>
                  <button
                    type="button"
                    onClick={() => imageInputRef.current?.click()}
                    className="w-full px-3 py-2 text-left flex items-center gap-2 hover:bg-[#F4F7F4] text-slate-700 cursor-pointer"
                  >
                    <ImageIcon className="w-4 h-4 text-[#4F6F52]" />
                    Upload Screenshot
                  </button>
                  <button
                    type="button"
                    onClick={() => docInputRef.current?.click()}
                    className="w-full px-3 py-2 text-left flex items-center gap-2 hover:bg-[#F4F7F4] text-slate-700 cursor-pointer"
                  >
                    <FileText className="w-4 h-4 text-[#4F6F52]" />
                    Upload Document
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowAttachMenu(false);
                      setShowCameraModal(true);
                    }}
                    className="w-full px-3 py-2 text-left flex items-center gap-2 hover:bg-[#F4F7F4] text-slate-700 cursor-pointer"
                  >
                    <Camera className="w-4 h-4 text-[#4F6F52]" />
                    Take Photo
                  </button>
                </div>
              )}
            </div>

            {/* Voice Input (Microphone) Button + Transcription Language */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label={isListening ? 'Stop voice input' : 'Start voice input'}
                onClick={handleToggleVoice}
                className={`p-2 rounded-xl cursor-pointer transition ${
                  isListening
                    ? 'bg-rose-100 text-rose-700'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-[#3A5A40]'
                }`}
              >
                {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>
              <select
                aria-label="Voice transcription language"
                value={voiceLang}
                onChange={(e) => setVoiceLang(e.target.value as UILanguage)}
                className="text-[11px] rounded-lg border border-slate-200 bg-slate-50 px-1.5 py-1 text-slate-600 outline-none"
              >
                <option value="en">EN</option>
                <option value="kn">KN</option>
                <option value="hi">HI</option>
                <option value="ta">TA</option>
                <option value="te">TE</option>
              </select>
            </div>

            {/* Auto-Resizing Textarea */}
            <textarea
              ref={textareaRef}
              rows={1}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={isSending}
              placeholder="Ask Mosamukta AI anything..."
              aria-label="Ask Mosamukta AI anything"
              className="flex-1 bg-transparent py-2 text-sm text-slate-900 placeholder:text-slate-400 outline-none resize-none max-h-36 disabled:opacity-60"
            />

            {/* Send / Stop Generation Button */}
            {isSending ? (
              <button
                type="button"
                aria-label="Stop generation"
                onClick={handleStopGeneration}
                className="p-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white cursor-pointer transition shrink-0"
              >
                <Square className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                aria-label="Send message"
                disabled={!inputText.trim() && !attachedImage && !attachedDoc}
                onClick={() => void handleSend()}
                className="p-2.5 rounded-xl bg-[#4F6F52] hover:bg-[#3A5A40] text-white disabled:opacity-40 cursor-pointer transition shrink-0"
              >
                <Send className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Camera Modal */}
      {showCameraModal && (
        <CameraCaptureModal
          onCaptureConfirmed={(dataUrl) => {
            setShowCameraModal(false);
            setAttachedImage({ name: `camera-${Date.now()}.jpg`, dataUrl });
          }}
          onFallbackUpload={() => imageInputRef.current?.click()}
          onClose={() => setShowCameraModal(false)}
        />
      )}
    </div>
  );
};
