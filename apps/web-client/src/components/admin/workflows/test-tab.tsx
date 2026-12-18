'use client';

import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { useTranslations } from 'next-intl';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { toast } from 'sonner';
import {
  AlertTriangle,
  ChevronDown,
  Clock,
  Coins,
  Loader2,
  Mic,
  Send,
  SquarePen,
  User,
  Zap,
} from 'lucide-react';
import {
  useAdminTestExecuteStream,
  useAdminWorkflowMutations,
} from '@/hooks/automation/use-admin-workflows';
import {
  useLoadAdminConversation,
  useRenameAdminConversation,
} from '@/hooks/messaging/use-admin-conversations';
import { useDictation } from '@/hooks/use-dictation';
import RecordingBar from '@/components/ui/recording-bar';
import { useApiErrorMessage } from '@/hooks/shared/use-api-error-message';
import { ConversationHistoryMenu } from './conversation-history-menu';
import {
  CatalogImagesPreview,
  adminConversationImageUrl,
  readCatalogImageCaptions,
} from '@/components/datasets/catalog-images-preview';
import type {
  AdminTestExecutionDetail,
  AdminWorkflowDetail,
} from '@/lib/api/endpoints/automation/workflows/workflows-admin-api';
import { toApiError } from '@/lib/api/api-error';
import { eventString } from '@/lib/api/endpoints/automation/workflows/stream-types';

interface Props {
  workflow: AdminWorkflowDetail;
}

interface ThreadMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** Descripciones de las imágenes de catálogo que mandó el agente, en orden. */
  images?: string[];
  /** Id real del mensaje guardado: el local de streaming es temporal y no sirve para pedirlas. */
  imagesMessageId?: string;
}

interface ExecRecord {
  turnId: string;
  executionId?: string;
  /** `polling`: post-procesamiento del gateway aún en vuelo tras cerrar el stream. */
  status: 'starting' | 'polling' | 'done';
  detail: AdminTestExecutionDetail | null;
}

const STATUS_STYLE_KEY: Record<string, { labelKey: string; className: string }> = {
  COMPLETED: {
    labelKey: 'statusCompleted',
    className: 'bg-[var(--badge-success-bg-solid)] text-[var(--badge-success-text-solid)]',
  },
  FAILED: {
    labelKey: 'statusFailed',
    className: 'bg-[var(--badge-danger-bg-solid)] text-[var(--badge-danger-text-solid)]',
  },
  RUNNING: {
    labelKey: 'statusRunning',
    className: 'bg-[var(--badge-warning-bg-solid)] text-[var(--badge-warning-text-solid)]',
  },
  PENDING: {
    labelKey: 'statusPending',
    className: 'bg-[var(--badge-warning-bg-solid)] text-[var(--badge-warning-text-solid)]',
  },
  CANCELLED: {
    labelKey: 'statusCancelled',
    className: 'bg-[var(--surface-tint)] text-text-secondary',
  },
  TIMEOUT: { labelKey: 'statusTimeout', className: 'bg-[var(--surface-tint)] text-text-secondary' },
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// El stream cierra apenas termina de emitir tokens, pero el post-procesamiento
// (guardar mensaje, calcular costo, marcar COMPLETED/FAILED) sigue en background del
// lado del gateway — ver el comentario en handleStreamFilteringAndMonitoring(). Pedir
// la ejecución una sola vez justo al cerrar el stream casi siempre la agarra a medias
// (PENDING/RUNNING). Se reintenta unas pocas veces con espera corta hasta que quede
// en un estado final, o se agotan los intentos y se muestra lo último que haya.
const POLL_INTERVAL_MS = 500;
const POLL_MAX_TRIES = 10;

/**
 * Corre el workflow tal cual lo haría el cliente (mismo `executeStream()` del
 * gateway), pero por el canal `admin-test`: no descuenta créditos ni cuenta en las
 * estadísticas de la organización — ver el comentario de
 * `WorkflowsExecutionAdminController`. El backend (`assertInternalForTesting`) rechaza
 * probar acá un workflow ya publicado, así que si no es interno ni se intenta.
 *
 * Solo streaming por ahora (v1): es lo que da la mejor experiencia para probar un
 * workflow conversacional y ya existe todo el parseo SSE probado en producción para
 * calcarlo (ver workflows-admin-test-stream.ts). Las variantes síncrona/async+polling
 * del backend quedan sin usar hasta que haga falta un caso que streaming no cubra.
 */
export function TestTab({ workflow }: Props) {
  const t = useTranslations('Admin.TestTab');
  const getApiErrorMessage = useApiErrorMessage();
  const [thread, setThread] = useState<ThreadMessage[]>([]);
  const [input, setInput] = useState('');
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [execHistory, setExecHistory] = useState<ExecRecord[]>([]);
  const [title, setTitle] = useState<string | null>(null);
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const {
    execute,
    messages: streamContent,
    isStreaming,
    error,
    clear,
  } = useAdminTestExecuteStream();
  const { getTestExecution } = useAdminWorkflowMutations();
  const loadConversation = useLoadAdminConversation();
  const renameConversation = useRenameAdminConversation();

  // Mismo dictado que el chat real de conversaciones: transcribe y lo pone en el
  // composer, no lo manda solo — el operador puede corregir antes de enviar.
  const handleTranscribed = (text: string) => {
    setInput((previous) => (previous.trim() ? `${previous.trim()} ${text}` : text));
  };
  const dictation = useDictation(handleTranscribed);

  const wasStreamingRef = useRef(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const panelBottomRef = useRef<HTMLDivElement>(null);

  // Vuelca el streaming al hilo en vivo, token a token — mismo patrón que el chat real
  // en (dashboard)/conversations/[conversationId]/page.tsx: mientras isStreaming (o en
  // la transición true→false de un stream que llegó todo junto) reemplaza el último
  // mensaje si ya es del assistant, si no agrega uno nuevo.
  useEffect(() => {
    const justFinished = wasStreamingRef.current && !isStreaming;
    wasStreamingRef.current = isStreaming;

    if ((isStreaming || justFinished) && streamContent) {
      setThread((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role === 'assistant' && last.id.startsWith('streaming-')) {
          return [...prev.slice(0, -1), { ...last, content: streamContent }];
        }
        return [
          ...prev,
          { id: `streaming-${Date.now()}`, role: 'assistant', content: streamContent },
        ];
      });
    }
  }, [streamContent, isStreaming]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [thread.length, isStreaming]);

  const lastExecStatus = execHistory[execHistory.length - 1]?.status;
  useEffect(() => {
    panelBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [execHistory.length, lastExecStatus]);

  if (!workflow.isInternal) {
    return (
      <div className="mx-auto max-w-2xl py-16 text-center text-sm">
        <p className="flex items-center justify-center gap-2 font-medium text-text-primary">
          <AlertTriangle size={14} /> {t('alreadyPublished')}
        </p>
        <p className="mt-1 text-text-secondary">{t('alreadyPublishedHint')}</p>
      </div>
    );
  }

  const pollExecution = async (turnId: string, executionId: string) => {
    for (let attempt = 0; attempt < POLL_MAX_TRIES; attempt++) {
      try {
        const detail = await getTestExecution.mutateAsync({
          executionId,
          organizationId: workflow.organization.id,
        });
        const settled = detail.status !== 'PENDING' && detail.status !== 'RUNNING';
        setExecHistory((prev) =>
          prev.map((rec) =>
            rec.turnId === turnId ? { ...rec, detail, status: settled ? 'done' : 'polling' } : rec,
          ),
        );
        if (settled) return;
      } catch {
        // Un intento fallido no debe tumbar el polling completo — se reintenta.
      }
      await sleep(POLL_INTERVAL_MS);
    }
    // Se agotaron los intentos: se deja marcado como terminado igual, con lo último
    // que se haya alcanzado a leer (mejor eso que un spinner colgado para siempre).
    setExecHistory((prev) =>
      prev.map((rec) => (rec.turnId === turnId ? { ...rec, status: 'done' } : rec)),
    );
  };

  const handleSend = async () => {
    const trimmed = input.trim();
    if (!trimmed || isStreaming) return;

    const turnId = `turn-${Date.now()}`;
    setThread((prev) => [...prev, { id: `user-${Date.now()}`, role: 'user', content: trimmed }]);
    setInput('');
    setExecHistory((prev) => [...prev, { turnId, status: 'starting', detail: null }]);

    let executionId: string | undefined;

    await execute(
      workflow.id,
      workflow.organization.id,
      { message: trimmed },
      conversationId ? { conversationId } : undefined,
      (event, data) => {
        if (event === 'images') {
          // Mismo evento que el chat del panel de usuario: el gateway guardó la respuesta antes de
          // cerrar el stream y manda su id real para pedir las fotos.
          const payload = data as { messageId?: string; images?: { caption?: string }[] };
          if (payload?.messageId && payload.images?.length) {
            const captions = payload.images.map((image) => image.caption ?? '');
            setThread((prev) => {
              const last = prev[prev.length - 1];
              if (last?.role !== 'assistant') return prev;
              return [
                ...prev.slice(0, -1),
                { ...last, images: captions, imagesMessageId: payload.messageId },
              ];
            });
          }
          return;
        }
        const value = eventString(data);
        if (event === 'conversation_id') setConversationId(value);
        if (event === 'execution_id') {
          executionId = value;
          setExecHistory((prev) =>
            prev.map((rec) => (rec.turnId === turnId ? { ...rec, executionId: value } : rec)),
          );
        }
      },
    );

    if (!executionId) {
      // No debería pasar (el backend manda `execution_id` al abrir el stream), pero si
      // por lo que sea nunca llega, mejor mostrar "sin detalle" que dejar la tarjeta
      // pegada en "ejecutando" para siempre.
      setExecHistory((prev) =>
        prev.map((rec) => (rec.turnId === turnId ? { ...rec, status: 'done' } : rec)),
      );
      return;
    }
    await pollExecution(turnId, executionId);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleReset = () => {
    setThread([]);
    setInput('');
    setConversationId(undefined);
    setExecHistory([]);
    setTitle(null);
    setIsEditingTitle(false);
    clear();
  };

  /**
   * Carga una conversación real del workflow (cualquier canal, no solo las de esta
   * pestaña) elegida desde el reloj: hidrata el hilo y el panel de ejecuciones con lo
   * que ya pasó, y deja `conversationId` puesto — si mandás un mensaje después, sigue
   * esta misma conversación en vez de abrir una nueva.
   */
  const handleSelectConversation = async (id: string) => {
    try {
      const detail = await loadConversation.mutateAsync({
        id,
        organizationId: workflow.organization.id,
        workflowId: workflow.id,
      });

      clear();
      setConversationId(detail.id);
      setTitle(detail.title);
      setIsEditingTitle(false);
      setThread(
        detail.messages.map((m) => ({
          id: m.id,
          role: m.role === 'USER' ? 'user' : 'assistant',
          content: m.content,
          images: readCatalogImageCaptions(m.metadata ?? undefined, m.role),
        })),
      );
      setExecHistory(
        detail.executions.map((e) => ({
          turnId: `hist-${e.id}`,
          executionId: e.id,
          status: 'done',
          detail: e,
        })),
      );
    } catch (caught) {
      const err = toApiError(caught);
      toast.error(getApiErrorMessage(err));
    }
  };

  const startEditingTitle = () => {
    setTitleDraft(title ?? '');
    setIsEditingTitle(true);
  };

  const commitTitle = () => {
    const trimmed = titleDraft.trim();
    if (!conversationId || !trimmed || trimmed === title) {
      setIsEditingTitle(false);
      return;
    }
    renameConversation.mutate(
      { id: conversationId, organizationId: workflow.organization.id, title: trimmed },
      {
        onSuccess: () => {
          setTitle(trimmed);
          setIsEditingTitle(false);
        },
        onError: (err) => {
          toast.error(getApiErrorMessage(err));
          setIsEditingTitle(false);
        },
      },
    );
  };

  const lastId = thread[thread.length - 1]?.id;

  return (
    // La altura fija en móvil (70vh) es un fallback nomás — ahí no es prioridad.
    // En desktop (lg+) sí importa: `lg:h-[calc(100vh-11rem)]` resta la barra sticky
    // de arriba (título + tabs, ~93px con su margen) y el padding inferior del
    // layout de admin (lg:p-8, 32px), para que el chat ocupe todo lo que queda del
    // viewport en vez de quedarse corto con un porcentaje arbitrario.
    <div className="flex h-[70vh] w-full gap-4 lg:h-[calc(100vh-11rem)]">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            {!conversationId ? (
              <span className="text-sm font-medium text-text-secondary">
                {t('newConversation')}
              </span>
            ) : isEditingTitle ? (
              <input
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitTitle();
                  } else if (e.key === 'Escape') {
                    setIsEditingTitle(false);
                  }
                }}
                onBlur={commitTitle}
                autoFocus
                className="w-full max-w-xs border-b border-border-hover bg-transparent text-sm font-medium text-text-primary outline-none"
              />
            ) : (
              <button
                type="button"
                onClick={startEditingTitle}
                data-tooltip={t('renameConversationTitle')}
                className="max-w-xs truncate text-sm font-medium text-text-primary transition-opacity hover:opacity-70"
              >
                {title || t('untitled')}
              </button>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <ConversationHistoryMenu
              organizationId={workflow.organization.id}
              workflowId={workflow.id}
              onSelect={handleSelectConversation}
            />
            <button
              type="button"
              onClick={handleReset}
              disabled={thread.length === 0 && !conversationId}
              data-tooltip={t('newTestConversation')}
              aria-label={t('newTestConversation')}
              className="flex-shrink-0 rounded-xl p-2 text-text-secondary transition-colors hover:bg-[var(--surface-tint)] hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-30"
            >
              <SquarePen size={18} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {thread.length === 0 ? (
            <p className="flex h-full items-center justify-center text-center text-sm text-text-secondary">
              {t('startPrompt', { name: workflow.name })}
            </p>
          ) : (
            <div className="space-y-4">
              {thread.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`flex max-w-[85%] gap-2.5 ${msg.role === 'user' ? 'flex-row-reverse' : ''}`}
                  >
                    <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center">
                      {msg.role === 'user' ? (
                        <div className="flex h-6 w-6 items-center justify-center rounded-full bg-accent text-text-inverse">
                          <User size={12} strokeWidth={2.5} />
                        </div>
                      ) : (
                        // Sin badge/círculo de fondo: es el logo de Tesseract, no un
                        // avatar genérico — se ve mejor suelto que metido en una insignia.
                        <div
                          className={`relative h-4 w-4 ${
                            isStreaming && msg.id === lastId ? 'animate-spin' : ''
                          }`}
                        >
                          <Image
                            src="/favicon.svg"
                            alt=""
                            fill
                            className="object-contain [filter:var(--logo-filter)]"
                          />
                        </div>
                      )}
                    </div>
                    <div
                      className={`rounded-2xl px-3.5 py-2.5 text-sm ${
                        msg.role === 'user'
                          ? 'bg-surface-message text-text-primary'
                          : 'text-text-primary'
                      }`}
                    >
                      {msg.role === 'user' ? (
                        <span className="whitespace-pre-wrap">{msg.content}</span>
                      ) : msg.content ? (
                        <div className="prose prose-sm max-w-none break-words text-text-primary [&>p:last-child]:mb-0 [&>p]:mb-2">
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
                        </div>
                      ) : (
                        <Loader2 size={14} className="animate-spin text-text-secondary" />
                      )}
                      {msg.images && conversationId && (
                        <CatalogImagesPreview
                          imageUrl={adminConversationImageUrl(
                            workflow.organization.id,
                            conversationId,
                            msg.imagesMessageId ?? msg.id,
                          )}
                          captions={msg.images}
                        />
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
          {error && (
            <p className="mt-3 rounded-xl border border-[var(--danger-banner-border)] bg-[var(--danger-banner-bg)] px-3 py-2 text-xs text-[var(--danger-text-adaptive)]">
              {error ? getApiErrorMessage(error) : t('executeError')}
            </p>
          )}
          <div ref={bottomRef} />
        </div>

        <div className="mt-3 flex items-end gap-2 rounded-[26px] border border-border bg-surface p-2 pl-4 shadow-sm transition-shadow focus-within:shadow-md">
          {dictation.isActive ? (
            <RecordingBar
              analyser={dictation.analyser}
              seconds={dictation.seconds}
              isProcessing={dictation.state === 'processing'}
              isTranscribingSegment={dictation.isTranscribingSegment}
              transcript={input}
              onStop={dictation.stop}
              onCancel={dictation.cancel}
            />
          ) : (
            <>
              <textarea
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={t('inputPlaceholder')}
                className="scrollbar-hide max-h-[120px] min-h-[24px] flex-1 resize-none overflow-y-auto bg-transparent py-2 text-sm leading-relaxed text-text-primary outline-none placeholder:text-input-placeholder"
              />
              <button
                type="button"
                onClick={dictation.start}
                disabled={isStreaming}
                data-tooltip={t('dictateByVoice')}
                aria-label={t('dictateByVoice')}
                className="flex-shrink-0 rounded-full p-2 text-text-secondary transition-colors hover:bg-[var(--surface-tint)] hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-30"
              >
                <Mic size={20} />
              </button>
              <button
                type="button"
                onClick={handleSend}
                disabled={!input.trim() || isStreaming}
                className="mb-0.5 mr-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-text-inverse transition-opacity hover:opacity-90 disabled:opacity-40"
              >
                {isStreaming ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Panel de ejecuciones — oculto por debajo de lg: el chat ya va apretado ahí y
          esta pantalla es casi exclusiva de desktop. w-96 y no w-80: con el chat ya
          sin tope de ancho, dejar el panel angosto se sentía desperdiciado — más aire
          para leer un stack trace sin que se vuelva un scroll horizontal. */}
      <div className="hidden w-96 shrink-0 flex-col lg:flex">
        <p className="mb-3 text-xs font-medium text-text-secondary">{t('sessionExecutions')}</p>
        <div className="flex-1 space-y-2 overflow-y-auto rounded-xl border border-border p-4">
          {execHistory.length === 0 ? (
            <p className="flex h-full items-center justify-center text-center text-xs text-text-secondary">
              {t('noExecutionsYet')}
            </p>
          ) : (
            execHistory.map((rec, i) => (
              <ExecutionCard key={rec.turnId} record={rec} turn={i + 1} />
            ))
          )}
          <div ref={panelBottomRef} />
        </div>
      </div>
    </div>
  );
}

function ExecutionCard({ record, turn }: { record: ExecRecord; turn: number }) {
  const t = useTranslations('Admin.TestTab');
  const { detail, status } = record;
  const style = detail ? (STATUS_STYLE_KEY[detail.status] ?? STATUS_STYLE_KEY.PENDING) : null;
  const cost = detail ? Number(detail.cost) : 0;

  return (
    <div className="rounded-xl border border-border p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-text-primary">{t('turnLabel', { turn })}</span>
        {status !== 'done' ? (
          <span className="inline-flex items-center gap-1 text-text-secondary">
            <Loader2 size={11} className="animate-spin" />
            {status === 'starting' ? t('executing') : t('processing')}
          </span>
        ) : style ? (
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${style.className}`}>
            {t(style.labelKey)}
          </span>
        ) : (
          <span className="text-text-tertiary">{t('noDetail')}</span>
        )}
      </div>

      {detail && (
        <>
          <div
            className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-text-secondary"
            style={{ fontVariantNumeric: 'tabular-nums' }}
          >
            <span className="inline-flex items-center gap-1">
              <Clock size={11} /> {detail.duration ?? 0}s
            </span>
            <span className="inline-flex items-center gap-1">
              <Zap size={11} /> {t('tokensAbbrev', { count: detail.tokensUsed ?? 0 })}
            </span>
            <span className="inline-flex items-center gap-1">
              <Coins size={11} /> ${cost.toFixed(4)}
            </span>
          </div>

          {detail.status === 'FAILED' && detail.error && (
            <div className="mt-2 rounded-lg border border-[var(--danger-banner-border)] bg-[var(--danger-banner-bg)] p-2 text-[var(--danger-text-adaptive)]">
              <p className="break-words">{detail.error}</p>
              {detail.errorStack && (
                <details className="mt-1">
                  <summary className="flex cursor-pointer select-none items-center gap-1 text-[10px] font-medium">
                    <ChevronDown size={10} /> {t('stackTrace')}
                  </summary>
                  <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-[var(--surface-tint)] p-1.5 text-[10px] text-text-secondary">
                    {detail.errorStack}
                  </pre>
                </details>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
