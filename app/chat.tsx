"use client";

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { plainLinks, speechChunks, toSpeakableText } from "@/lib/speech";
import ThemeToggle from "./theme-toggle";

type Message = {
  role: "user" | "assistant";
  text: string;
  /** Server signature that allows this answer to be read by the AI voice. */
  speechToken?: string;
};

// A tiny silent clip, played during a tap so phones allow audio to start later.
const SILENT_WAV =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";

// `label` is shown on the button; `question` is what is asked (a short label can be vague).
const SUGGESTIONS = [
  { label: "Que serviços disponibiliza a Liga?" },
  {
    label: "Informações sobre rastreios",
    question: "Onde e quando posso fazer rastreios gratuitos da LPCC?",
  },
  { label: "Como posso pedir apoio social?" },
  { label: "Como posso ser voluntário?" },
];

const PHONE = "808 255 255";
const MAX_RECORDING_SECONDS = 60;

// Prefer formats Gemini accepts; browsers support different ones.
const RECORDING_TYPES = ["audio/ogg;codecs=opus", "audio/webm;codecs=opus", "audio/webm", "audio/mp4"];

/** Turns plain URLs and e-mail addresses into links. */
function linkify(text: string, keyPrefix: string): ReactNode[] {
  return text.split(/(https?:\/\/[^\s)]+|[\w.+-]+@[\w-]+\.[\w.-]+)/g).map((part, i) => {
    const key = `${keyPrefix}-${i}`;
    // Punctuation right after a link ends the sentence; keep it as text.
    const trailing = part.match(/[.,;:!?]+$/)?.[0] ?? "";
    const target = part.slice(0, part.length - trailing.length);
    if (/^https?:\/\//.test(part)) {
      return (
        <Fragment key={key}>
          <a href={target} target="_blank" rel="noopener noreferrer">
            {target}
          </a>
          {trailing}
        </Fragment>
      );
    }
    if (/^[\w.+-]+@[\w-]+\.[\w.-]+$/.test(part)) {
      return (
        <Fragment key={key}>
          <a href={`mailto:${target}`}>{target}</a>
          {trailing}
        </Fragment>
      );
    }
    return <Fragment key={key}>{part}</Fragment>;
  });
}

/** Renders the small subset of Markdown the model uses (paragraphs, bullets, bold). */
function renderText(rawText: string): ReactNode {
  const text = plainLinks(rawText);
  const inline = (line: string) =>
    line.split(/\*\*(.+?)\*\*/g).map((part, i) =>
      i % 2 === 1 ? <strong key={i}>{linkify(part, `b${i}`)}</strong> : (
        <Fragment key={i}>{linkify(part, `t${i}`)}</Fragment>
      ),
    );

  const blocks: ReactNode[] = [];
  let bullets: string[] = [];
  const flush = () => {
    if (bullets.length) {
      blocks.push(
        <ul key={blocks.length}>
          {bullets.map((b, i) => (
            <li key={i}>{inline(b)}</li>
          ))}
        </ul>,
      );
      bullets = [];
    }
  };

  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const bullet = line.match(/^[-*•]\s+(.*)$/) ?? line.match(/^\d+[.)]\s+(.*)$/);
    if (bullet) {
      bullets.push(bullet[1]);
    } else {
      flush();
      if (line) blocks.push(<p key={blocks.length}>{inline(line.replace(/^#+\s*/, ""))}</p>);
    }
  }
  flush();
  return blocks;
}

function canSpeak() {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

/** Reads text with the device's built-in voice (used when the AI voice is unavailable). */
function speak(text: string, onEnd?: () => void, alreadySpeakable = false) {
  if (!canSpeak()) return;
  const synth = window.speechSynthesis;
  synth.cancel();
  const utterance = new SpeechSynthesisUtterance(alreadySpeakable ? text : toSpeakableText(text));
  utterance.lang = "pt-PT";
  const voices = synth.getVoices();
  utterance.voice =
    voices.find((v) => v.lang === "pt-PT") ?? voices.find((v) => v.lang.startsWith("pt")) ?? null;
  if (onEnd) {
    utterance.onend = onEnd;
    utterance.onerror = onEnd;
  }
  synth.speak(utterance);
}

/** Asks the server for the AI-voice audio of one part of an answer. */
async function fetchSpeech(message: Message, part: number): Promise<string> {
  const res = await fetch("/api/speak", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: message.text, token: message.speechToken, part }),
  });
  if (!res.ok) throw new Error(`speak ${res.status}`);
  return URL.createObjectURL(await res.blob());
}

/** Frees the audio kept in memory for the answers of a conversation. */
function releaseAudio(cache: Map<number, Promise<string>[]>) {
  cache.forEach((parts) => parts.forEach((p) => p.then(URL.revokeObjectURL, () => {})));
  cache.clear();
}

const MicIcon = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </svg>
);

const StopIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <rect x="6" y="6" width="12" height="12" rx="2" />
  </svg>
);

const SendIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M3 20.5 21 12 3 3.5v7l12 1.5-12 1.5z" />
  </svg>
);

const SpeakerIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M11 5 6 9H2v6h4l5 4V5z" />
    <path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" />
  </svg>
);

export default function Chat() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [speakingIndex, setSpeakingIndex] = useState<number | null>(null);
  const [preparingIndex, setPreparingIndex] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Shown again on every visit, so the safety notice is never hidden by default.
  const [showInfo, setShowInfo] = useState(true);

  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const timerRef = useRef<number | null>(null);
  const messagesRef = useRef<Message[]>([]);
  messagesRef.current = messages;
  // Lets "Nova conversa" cancel an answer that is still loading.
  const requestRef = useRef<AbortController | null>(null);
  // AI voice: one audio player, reused, and the audio of each answer kept for this visit.
  const audioRef = useRef<HTMLAudioElement | null>(null);
  // For each answer, the audio of each of its parts (requested together, played in order).
  const audioCacheRef = useRef(new Map<number, Promise<string>[]>());
  const playIdRef = useRef(0);

  // Follow the conversation, but leave the welcome screen at the top.
  useEffect(() => {
    if (messages.length === 0 && !busy && !transcribing) return;
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, busy, transcribing]);

  // Some browsers load speech voices asynchronously.
  useEffect(() => {
    if (canSpeak()) window.speechSynthesis.getVoices();
    const cache = audioCacheRef.current;
    return () => {
      if (canSpeak()) window.speechSynthesis.cancel();
      audioRef.current?.pause();
      releaseAudio(cache);
    };
  }, []);

  // Grow the text box with its content.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [input]);

  /**
   * Phones only let audio play right after a tap. Calling this during a tap
   * "unlocks" the shared player, so an answer can still be read when it arrives later.
   */
  function unlockAudio() {
    if (!audioRef.current) audioRef.current = new Audio();
    const audio = audioRef.current;
    if (!audio.src || audio.paused) {
      audio.src = SILENT_WAV;
      audio.play().catch(() => {});
    }
  }

  function stopSpeaking() {
    playIdRef.current++;
    audioRef.current?.pause();
    if (canSpeak()) window.speechSynthesis.cancel();
    setSpeakingIndex(null);
    setPreparingIndex(null);
  }

  /**
   * Reads an answer with the natural AI voice, part by part: the first (short) part
   * starts playing while the others are still being prepared. Falls back to the
   * device voice for whatever is left if the AI voice fails.
   */
  async function playAnswer(index: number, message: Message) {
    stopSpeaking();
    const playId = playIdRef.current;
    const stale = () => playId !== playIdRef.current;
    const done = () => setSpeakingIndex((c) => (c === index ? null : c));
    const parts = speechChunks(message.text);
    const useDeviceVoice = (fromPart: number) => {
      if (!canSpeak() || stale()) return;
      setSpeakingIndex(index);
      speak(parts.slice(fromPart).join(" "), done, true);
    };
    if (!message.speechToken || parts.length === 0) return useDeviceVoice(0);

    let audioParts = audioCacheRef.current.get(index);
    if (!audioParts) {
      audioParts = parts.map((_, part) => fetchSpeech(message, part));
      // Avoid "unhandled rejection" noise; failures are handled when each part plays.
      audioParts.forEach((p) => p.catch(() => {}));
      audioCacheRef.current.set(index, audioParts);
    }

    if (!audioRef.current) audioRef.current = new Audio();
    const audio = audioRef.current;
    setPreparingIndex(index);
    for (let part = 0; part < parts.length; part++) {
      let url: string;
      try {
        url = await audioParts[part];
      } catch {
        // Don't keep a failed part: next time, try the AI voice again.
        audioCacheRef.current.delete(index);
        setPreparingIndex((c) => (c === index ? null : c));
        return useDeviceVoice(part);
      }
      if (stale()) return;

      // Ends when the part finishes, fails, or is paused by "Parar".
      const ended = new Promise<void>((resolve) => {
        audio.onended = () => resolve();
        audio.onerror = () => resolve();
        audio.onpause = () => resolve();
      });
      audio.src = url;
      try {
        await audio.play();
      } catch {
        setPreparingIndex((c) => (c === index ? null : c));
        return useDeviceVoice(part);
      }
      setPreparingIndex((c) => (c === index ? null : c));
      setSpeakingIndex(index);
      await ended;
      if (stale()) return;
    }
    done();
  }

  function toggleSpeak(index: number, message: Message) {
    if (speakingIndex === index || preparingIndex === index) return stopSpeaking();
    unlockAudio();
    playAnswer(index, message);
  }

  async function send(text: string, fromVoice = false) {
    const trimmed = text.trim();
    if (!trimmed || busy) return;

    const before = messagesRef.current;
    const history = [...before, { role: "user" as const, text: trimmed }];
    setMessages(history);
    setInput("");
    setError(null);
    setBusy(true);
    const controller = new AbortController();
    requestRef.current = controller;

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: history.map(({ role, text }) => ({ role, text })),
        }),
        signal: controller.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (controller.signal.aborted) return;
      if (!res.ok) throw new Error(data.error ?? "Ocorreu um erro. Tente novamente.");

      const reply: Message = { role: "assistant", text: data.text, speechToken: data.speechToken };
      setMessages([...history, reply]);
      // Questions asked by voice are answered out loud.
      if (fromVoice) playAnswer(history.length, reply);
    } catch (err) {
      if (controller.signal.aborted) return;
      // Put the question back in the box so it can be sent again.
      setMessages(before);
      setInput(trimmed);
      setError(
        err instanceof TypeError
          ? "Sem ligação à internet. Verifique a ligação e tente novamente."
          : err instanceof Error
            ? err.message
            : "Ocorreu um erro. Tente novamente.",
      );
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null;
        setBusy(false);
      }
    }
  }

  function newConversation() {
    requestRef.current?.abort();
    requestRef.current = null;
    setBusy(false);
    stopSpeaking();
    releaseAudio(audioCacheRef.current);
    setMessages([]);
    setInput("");
    setError(null);
  }

  async function startRecording() {
    setError(null);
    stopSpeaking();
    unlockAudio();

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("Este navegador não permite usar o microfone. Pode escrever a sua pergunta.");
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError(
        "Não foi possível usar o microfone. Confirme que deu autorização ao navegador para usar o microfone.",
      );
      return;
    }

    const mimeType = RECORDING_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];

    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    recorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      if (timerRef.current) window.clearInterval(timerRef.current);
      setRecording(false);
      const audio = new Blob(chunks, { type: recorder.mimeType });
      if (audio.size === 0) return;

      setTranscribing(true);
      try {
        const form = new FormData();
        form.append("audio", audio);
        const res = await fetch("/api/transcribe", { method: "POST", body: form });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error ?? "Não foi possível perceber a gravação.");
        if (!data.text) throw new Error("Não consegui ouvir. Pode tentar outra vez, falando perto do microfone?");
        setTranscribing(false);
        await send(data.text, true);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Não foi possível perceber a gravação.");
      } finally {
        setTranscribing(false);
      }
    };

    recorderRef.current = recorder;
    recorder.start();
    setSeconds(0);
    setRecording(true);
    timerRef.current = window.setInterval(() => {
      setSeconds((s) => {
        if (s + 1 >= MAX_RECORDING_SECONDS) stopRecording();
        return s + 1;
      });
    }, 1000);
  }

  function stopRecording() {
    unlockAudio();
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
  }

  const waiting = busy || transcribing;
  const started = messages.length > 0;

  return (
    <div className="app">
      <header className="header">
        <img className="logo" src="/lpcc-logo.png" alt="Liga Portuguesa Contra o Cancro" />
        <div className="header-title">
          <h1>Assistente Virtual</h1>
          <p>Estamos aqui para ajudar</p>
        </div>
        {started && (
          <button
            className="ghost-btn"
            onClick={newConversation}
            aria-label="Nova conversa"
            title="Nova conversa"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
            <span className="ghost-label">Nova conversa</span>
          </button>
        )}
        <ThemeToggle />
      </header>

      <main className="messages" ref={listRef} aria-live="polite">
        {!started && (
          <section className="welcome">
            <img className="welcome-avatar" src="/avatar.png" alt="" />
            <h2>Olá! Como posso ajudar?</h2>
            <p>
              Sou o assistente virtual da Liga Portuguesa Contra o Cancro. Respondo a perguntas
              sobre os nossos serviços e apoios.
            </p>
            <p className="how">
              <strong>Escreva</strong> a sua pergunta ou carregue em <strong>Falar</strong> e
              diga a sua pergunta em voz alta.
            </p>
            <div className="suggestions">
              {SUGGESTIONS.map(({ label, question }) => (
                <button
                  key={label}
                  className="chip"
                  onClick={() => send(question ?? label)}
                  disabled={waiting}
                >
                  {label}
                </button>
              ))}
            </div>
          </section>
        )}

        {messages.map((m, i) => (
          <div key={i} className={`row ${m.role}`}>
            {m.role === "assistant" && <img className="avatar" src="/avatar.png" alt="" />}
            <div className="bubble">
              <span className="sr-only">{m.role === "user" ? "Você disse:" : "Assistente:"}</span>
              {renderText(m.text)}
              {m.role === "assistant" && (
                <div className="bubble-actions">
                  {(m.speechToken || canSpeak()) && (
                    <button
                      className="listen"
                      onClick={() => toggleSpeak(i, m)}
                      aria-busy={preparingIndex === i}
                    >
                      {speakingIndex === i || preparingIndex === i ? <StopIcon /> : <SpeakerIcon />}
                      {preparingIndex === i
                        ? "A preparar…"
                        : speakingIndex === i
                          ? "Parar"
                          : "Ouvir"}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        ))}

        {waiting && (
          <div className="row assistant">
            <img className="avatar" src="/avatar.png" alt="" />
            <div className="bubble typing">
              <span className="dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              {transcribing ? "A ouvir a sua mensagem…" : "A procurar a resposta…"}
            </div>
          </div>
        )}
      </main>

      <div className="bottom">
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        {recording ? (
          <div className="recording-bar" role="status">
            <span className="rec-dot" aria-hidden="true" />
            <span className="rec-text">
              A gravar… Fale agora.
              <span className="rec-time">
                {" "}0:{String(seconds).padStart(2, "0")}
              </span>
            </span>
            <button className="stop-btn" onClick={stopRecording}>
              <StopIcon /> Parar e enviar
            </button>
          </div>
        ) : (
          <form
            className="composer"
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
          >
            <div className="composer-box">
              <textarea
                ref={inputRef}
                rows={1}
                value={input}
                maxLength={2000}
                placeholder="Escreva a sua pergunta…"
                aria-label="Escreva aqui a sua pergunta"
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    send(input);
                  }
                }}
              />
              {input.trim() ? (
                <button
                  type="submit"
                  className="send-btn"
                  disabled={waiting}
                  aria-label="Enviar"
                  title="Enviar"
                >
                  <SendIcon />
                </button>
              ) : (
                <button
                  type="button"
                  className="mic-btn"
                  onClick={startRecording}
                  disabled={waiting}
                >
                  <MicIcon /> Falar
                </button>
              )}
            </div>
          </form>
        )}

        <div className="info" id="info-panel" hidden={!showInfo}>
          <p className="disclaimer">
            Este assistente usa inteligência artificial e pode cometer erros. Não substitui o seu
            médico. Em caso de urgência, ligue <a href="tel:112">112</a>.
          </p>

          <footer className="footer">
            <span>
              Prefere falar com uma pessoa? Ligue para o geral{" "}
              <a href={`tel:${PHONE.replace(/\s/g, "")}`}>{PHONE}</a>
            </span>
            <span>
              Não guardamos as conversas · <a href="/privacidade">Privacidade</a>
            </span>
          </footer>
        </div>

        <button
          className="info-toggle"
          onClick={() => setShowInfo((v) => !v)}
          aria-expanded={showInfo}
          aria-controls="info-panel"
        >
          {showInfo ? "Ocultar informações" : "Mostrar informações"}
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
            className={showInfo ? "" : "flip"}>
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
      </div>
    </div>
  );
}
