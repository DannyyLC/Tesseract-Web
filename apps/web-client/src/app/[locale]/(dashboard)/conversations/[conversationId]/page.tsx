'use client';

import React, { useState, useRef, useEffect } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { Link, useRouter } from '@/i18n/routing';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Send,
  User,
  Loader2,
  ArrowLeft,
  Trash2,
  Archive,
  RefreshCw,
  AlertCircle,
  BellRing,
  Mic,
  ShieldBan,
  Pencil,
  CalendarClock,
} from 'lucide-react';
import { toast } from 'sonner';
import Image from 'next/image';
import { useWorkflow, useExecuteStream } from '@/hooks/automation/use-workflows';
import { useDraftPersistence } from '@/hooks/shared/use-draft-persistence';
import { useConversation, useConversationMutations } from '@/hooks/messaging/use-conversations';
import { useUser } from '@/hooks/identity/use-users';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Modal } from '@/components/ui/modal';
import PermissionGuard from '@/components/auth/permission-guard';
import { useAuth } from '@/hooks/identity/use-auth';
import { DEFAULT_TIMEZONE, ROLE_PERMISSIONS, type MessageInteractive } from '@tesseract/types';
import { useTranslations } from 'next-intl';
import RecordingBar from '@/components/ui/recording-bar';
import ConversationChannelMeta from '../_components/conversation-channel-meta';
import {
  WhatsappOptionsPreview,
  readWhatsappInteractive,
} from '../_components/whatsapp-options-preview';
import {
  CatalogImagesPreview,
  conversationImageUrl,
  readCatalogImageCaptions,
} from '@/components/datasets/catalog-images-preview';
import ConversationEventsModal from '../_components/conversation-events-modal';
import { useConversationEvents } from '@/hooks/automation/use-scheduled-events';
import { toApiError } from '@/lib/api/api-error';
import { useDictation } from '@/hooks/use-dictation';
import { useEndUserMutations } from '@/hooks/identity/use-end-users';
import { BlockContactModal } from '@/components/contacts';
import { eventString } from '@/lib/api/endpoints/automation/workflows/stream-types';

interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  /** Botones o lista con que salió por WhatsApp; ver `readWhatsappInteractive`. */
  interactive?: MessageInteractive;
  /** Descripciones de las imágenes de catálogo que mandó el agente, en orden. */
  images?: string[];
  /**
   * De dónde pedir las imágenes cuando llegaron en vivo (evento `images` del stream). El mensaje
   * local conserva su id temporal: cambiarlo remonta el nodo y framer-motion lo re-anima.
   */
  imagesSource?: { conversationId: string; messageId: string };
}

/**
 * En móvil el composer se queda bajo a propósito: el teclado virtual ya ocupa media
 * pantalla y crecer más dejaría la conversación sin sitio.
 */
const COMPOSER_MAX_HEIGHT_MOBILE = 120;

/**
 * En escritorio sobra sitio y poder releer lo que escribiste antes de enviarlo importa,
 * sobre todo dictando. Se limita además al 40% de la ventana para no comerse el chat en
 * portátiles de pantalla corta, donde 280px fijos serían demasiado.
 */
const COMPOSER_MAX_HEIGHT_DESKTOP = 280;
const COMPOSER_MAX_VIEWPORT_RATIO = 0.4;

/** Coincide con el breakpoint `md` de Tailwind, para que CSS y JS no discrepen. */
const DESKTOP_MEDIA_QUERY = '(min-width: 768px)';

function composerMaxHeight(): number {
  if (typeof window === 'undefined') return COMPOSER_MAX_HEIGHT_MOBILE;
  if (!window.matchMedia(DESKTOP_MEDIA_QUERY).matches) return COMPOSER_MAX_HEIGHT_MOBILE;

  return Math.min(
    COMPOSER_MAX_HEIGHT_DESKTOP,
    Math.round(window.innerHeight * COMPOSER_MAX_VIEWPORT_RATIO),
  );
}

export default function WorkflowChatPage() {
  const t = useTranslations('Conversations');
  const tDictation = useTranslations('Dictation');

  const THINKING_WORDS = [
    t('thinkingWord1'),
    t('thinkingWord2'),
    t('thinkingWord3'),
    t('thinkingWord4'),
    t('thinkingWord5'),
    t('thinkingWord6'),
  ];
  const params = useParams();
  const conversationId = params.conversationId as string;

  // Obtener detalles de la conversación primero
  // Si conversationId es 'new', no intentamos cargar la conversación
  const isNewConversation = conversationId === 'new';
  const { data: conversationData } = useConversation(isNewConversation ? '' : conversationId);
  const { unblockEndUser } = useEndUserMutations();
  const isContactBlocked = conversationData?.endUserBlockedAt != null;

  // Lo que se escribe aquí solo se guarda en el historial: el gateway no lo reenvía a
  // WhatsApp ni a Messenger, y fuera de la ventana de 24 h Meta exige plantilla. Se
  // bloquea el input para no dejar en el historial respuestas que el cliente nunca recibió.
  const channelLabelKey =
    conversationData?.channel === 'WHATSAPP'
      ? 'channelWhatsapp'
      : conversationData?.channel === 'MESSENGER'
        ? 'channelMessenger'
        : null;
  const channelName = channelLabelKey ? t(channelLabelKey) : null;
  const isAwaitingTakeControl =
    !!conversationData && !conversationData.userId && !conversationData.isHumanInTheLoop;
  const isInputLocked = isAwaitingTakeControl || channelName !== null;

  // Gestión de URL y router (Moved up for early access)
  const searchParams = useSearchParams();
  const router = useRouter();
  const workflowIdFromUrl = searchParams.get('workflowId');

  // Obtener detalles del workflow usando el ID de la conversación o el query param
  const { data: workflow, isLoading: isLoadingWorkflow } = useWorkflow(
    conversationData?.workflowId || workflowIdFromUrl || '',
  );

  // Obtener detalles del usuario
  const { data: user } = useUser(conversationData?.userId || '');

  // Hook de streaming
  const { execute, messages: streamContent, isStreaming, error, clear } = useExecuteStream();

  // Mutations
  const { updateConversation, deleteConversation } = useConversationMutations();

  const { data: authUser } = useAuth();
  const userPermissions = authUser ? ROLE_PERMISSIONS[authUser.role] || [] : [];
  const canUpdate = userPermissions.includes('conversations:update');
  const canReadEvents = userPermissions.includes('scheduled_events:read');
  const canManageEvents = userPermissions.includes('scheduled_events:manage');
  const tEvents = useTranslations('ScheduledEvents');
  // `?events=open` llega desde el listado cuando el cierre se rechazó por eventos programados:
  // se abren de entrada para que se puedan eliminar ahí mismo.
  const [isEventsOpen, setIsEventsOpen] = useState(() => searchParams.get('events') === 'open');
  // Solo el conteo de vivos para el botón de la cabecera; el modal trae el detalle.
  const { data: conversationEvents = [] } = useConversationEvents(
    conversationId,
    canReadEvents && conversationId !== 'new',
  );
  const liveEventsCount = conversationEvents.filter((event) =>
    ['PENDING', 'QUEUED', 'RUNNING'].includes(event.status),
  ).length;

  const [isEditing, setIsEditing] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [isHitlConfirmOpen, setIsHitlConfirmOpen] = useState(false);
  const [isCloseConfirmOpen, setIsCloseConfirmOpen] = useState(false);
  const [isBlockOpen, setIsBlockOpen] = useState(false);
  const [isHeaderCollapsed, setIsHeaderCollapsed] = useState(false);

  useEffect(() => {
    if (conversationData?.title) {
      setRenameValue(conversationData.title);
    } else if (workflow?.name) {
      setRenameValue(workflow.name);
    }
  }, [conversationData, workflow]);

  // Estado local de mensajes acumulados
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const lastScrollTop = useRef(0);
  const wasStreamingRef = useRef(false);
  const [thinkingIndex, setThinkingIndex] = useState(0);

  // Draft persistence
  const { loadDraft, saveDraft, clearDraft, migrateDraft } = useDraftPersistence(
    conversationId,
    workflowIdFromUrl || conversationData?.workflowId,
  );

  // Ref para guardar el ID de conversación pendiente mientras se hace streaming
  const pendingConversationId = useRef<string | null>(null);

  const isExternalUser = conversationData && !conversationData.userId;

  // Cargar borrador al montar el componente
  useEffect(() => {
    const draft = loadDraft();
    if (draft) {
      setInput(draft);
    }
  }, [conversationId, loadDraft]);

  // Guardar borrador cuando cambia el input (con debouncing automático)
  useEffect(() => {
    saveDraft(input);
  }, [input, saveDraft]);

  // Efecto para cargar historial de conversación
  useEffect(() => {
    if (conversationData && conversationData.messages) {
      // Si estamos haciendo streaming, NO sobrescribir con datos del servidor
      if (isStreaming) return;

      const serverMessages: Message[] = conversationData.messages.map((msg) => ({
        id: msg.id || Date.now().toString(),
        role: (msg.role as string).toLowerCase() as 'user' | 'assistant',
        content: msg.content,
        interactive: readWhatsappInteractive(msg.metadata, conversationData.channel, msg.role),
        images: readCatalogImageCaptions(msg.metadata, msg.role),
        timestamp: msg.createdAt
          ? new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          : '',
      }));

      setMessages((currentMessages) => {
        // Si no tenemos mensajes locales, usamos los del servidor
        if (currentMessages.length === 0) return serverMessages;

        // Estrategia de fusión inteligente (Anchor Match):
        // Buscamos el punto de sincronización: el último mensaje del servidor que existe en local.
        const lastServerMessage = serverMessages[serverMessages.length - 1];

        // Caso 1: El servidor tiene más mensajes o los mismos (recarga o navegación normal)
        // Si el último mensaje del servidor NO está en local, podría ser que el servidor avanzó (otra tab) o es carga inicial
        const localIndex = currentMessages.findIndex((m) => m.id === lastServerMessage?.id);

        if (localIndex !== -1) {
          // El servidor y local coinciden hasta cierto punto.
          // Verificamos si local tiene MÁS mensajes después de ese punto (ej: acabamos de mandar uno)
          if (localIndex < currentMessages.length - 1) {
            // Mantenemos la historia del servidor hasta el match, y agregamos la cola local
            const localTail = currentMessages.slice(localIndex + 1);
            return [...serverMessages, ...localTail];
          }
        }

        // Caso especial: El servidor NO trae el último mensaje que acabamos de generar (retraso de indexación/DB)
        // Buscamos el último mensaje LOCAL en el servidor
        const lastLocalMessage = currentMessages[currentMessages.length - 1];
        const serverHasIt = serverMessages.some((m) => m.id === lastLocalMessage.id);

        if (!serverHasIt) {
          // El servidor no tiene nuestro último mensaje.
          // Asumimos que es nuevo y lo preservamos adjuntándolo a lo que diga el servidor.
          // PERO debemos tener cuidado de duplicados si el ID no matchea (ej: ID temporal vs ID real).
          // Por simplicidad en este flujo: si local tiene 'tail' que no está en server, lo guardamos.

          // Buscamos el último mensaje del servidor en nuestra lista local para saber dónde 'cortar y pegar'
          // Iteramos hacia atrás en serverMessages para encontrar el primer match en local
          let matchIndexInLocal = -1;
          let matchIndexInServer = -1;

          for (let i = serverMessages.length - 1; i >= 0; i--) {
            const sMsg = serverMessages[i];
            const lIndex = currentMessages.findIndex(
              (m) => m.id === sMsg.id || (m.content === sMsg.content && m.role === sMsg.role),
            );
            if (lIndex !== -1) {
              matchIndexInLocal = lIndex;
              matchIndexInServer = i;
              break;
            }
          }

          if (matchIndexInLocal !== -1) {
            // Tenemos un punto común.
            // Server: [...A, B]
            // Local:  [...A, B, C, D]
            // Result: [...A, B (from server), C, D]
            const localTail = currentMessages.slice(matchIndexInLocal + 1);
            return [...serverMessages.slice(0, matchIndexInServer + 1), ...localTail];
          } else {
            // Disjoint sets? Raro. Usualmente server es master.
            // Pero si acabamos de navegar a /new y empezamos a chatear, server podría venir vacío o parcial.
            // Si server viene vacío y local tiene cosas, nos quedamos con local?
            if (serverMessages.length === 0 && currentMessages.length > 0) {
              return currentMessages;
            }

            // Si no hay match fiable, mantenemos local (user priority) si estamos en medio de una interacción
            // Ojo: esto podría desincronizar si editamos en otro lado. Pero el usuario pidió prioridad local.
            return currentMessages.length > serverMessages.length
              ? currentMessages
              : serverMessages;
          }
        }

        return serverMessages;
      });

      // Solo scrollear si cambió significativamente o es carga inicial
      if (messages.length === 0) {
        setTimeout(scrollToBottom, 100);
      }
    }
    // `messages.length` solo decide el scroll inicial; como dependencia volvería a mezclar
    // con los datos del servidor cada vez que cambia un mensaje local.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationData, isStreaming]);

  useEffect(() => {
    const isExternalUser = conversationData && !conversationData.userId;
    if (isExternalUser) {
      wasStreamingRef.current = isStreaming;
      return;
    }

    // Activo durante streaming O en la transición true→false (stream buffered que llega todo junto)
    const justFinished = wasStreamingRef.current && !isStreaming;
    wasStreamingRef.current = isStreaming;

    if ((isStreaming || justFinished) && streamContent) {
      setMessages((prev) => {
        const lastMsg = prev[prev.length - 1];
        if (lastMsg && lastMsg.role === 'assistant') {
          return [...prev.slice(0, -1), { ...lastMsg, content: streamContent }];
        }
        return [
          ...prev,
          {
            id: `streaming-${Date.now()}`,
            role: 'assistant',
            content: streamContent,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          },
        ];
      });
      scrollToBottom();
    }
  }, [streamContent, isStreaming, conversationData]);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  // Auto-scroll when messages change or streaming is active
  useEffect(() => {
    scrollToBottom();
  }, [messages.length, isStreaming]);

  // Ciclar palabras del thinking mientras espera respuesta
  useEffect(() => {
    if (!isStreaming) return;
    setThinkingIndex(0);
    const interval = setInterval(() => {
      setThinkingIndex((prev) => (prev + 1) % THINKING_WORDS.length);
    }, 2000);
    return () => clearInterval(interval);
  }, [isStreaming, THINKING_WORDS.length]);

  const handleChatScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;

    if (scrollTop === 0) {
      setIsHeaderCollapsed(false);
      lastScrollTop.current = 0;
      return;
    }

    if (scrollTop + clientHeight >= scrollHeight - 4) {
      setIsHeaderCollapsed(true);
      lastScrollTop.current = scrollTop;
      return;
    }

    const delta = scrollTop - lastScrollTop.current;
    if (Math.abs(delta) < 8) return;
    setIsHeaderCollapsed(delta > 0);
    lastScrollTop.current = scrollTop;
  };

  // Efecto para actualizar la URL SOLO cuando termine el streaming
  useEffect(() => {
    if (!isStreaming && pendingConversationId.current) {
      const newUrl = `/conversations/${pendingConversationId.current}`;
      router.replace(newUrl);
      pendingConversationId.current = null;
    }
  }, [isStreaming, router]);

  /**
   * Coloca la transcripción en el composer en vez de enviarla.
   *
   * Se añade a lo que ya hubiera escrito para no pisar texto, y devuelve el foco al
   * final para poder corregir de inmediato lo que el reconocimiento haya fallado.
   */
  const handleTranscribed = (text: string) => {
    setInput((previous) => (previous.trim() ? `${previous.trim()} ${text}` : text));
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    });
  };

  const dictation = useDictation(handleTranscribed);

  /**
   * Ajusta la altura del composer al contenido.
   *
   * Depende también del estado del dictado porque el `textarea` se desmonta mientras se
   * graba: al volver, el texto ya creció y hay que remedirlo aunque `input` no cambie en
   * ese instante.
   */
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const fitToContent = () => {
      textarea.style.height = 'inherit';
      textarea.style.height = `${Math.min(textarea.scrollHeight, composerMaxHeight())}px`;
    };

    fitToContent();
    // El tope de escritorio depende del alto de la ventana, así que hay que remedirlo
    // si se redimensiona.
    window.addEventListener('resize', fitToContent);
    return () => window.removeEventListener('resize', fitToContent);
  }, [input, dictation.isActive]);

  const handleSend = async () => {
    if (!input.trim() || isStreaming) return;

    const userMsg: Message = {
      id: Date.now().toString(),
      role: isExternalUser ? 'assistant' : 'user',
      content: input.trim(),
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    setMessages((prev) => [...prev, userMsg]);
    setInput('');

    // Mantener foco en el input
    setTimeout(() => {
      textareaRef.current?.focus();
    }, 0);

    // Limpiar estado previo del stream
    clear();

    // Ejecutar workflow
    const currentWorkflowId = conversationData?.workflowId || workflowIdFromUrl;

    // El título ya no se calcula aquí: lo pone el gateway al guardar el primer mensaje
    // (`buildConversationTitle`), que es el único punto por el que pasan todos los
    // canales. Cuando el stream termina, la navegación a la conversación nueva la trae
    // ya con nombre.
    if (currentWorkflowId) {
      execute(
        currentWorkflowId,
        { message: userMsg.content },
        isNewConversation ? undefined : { conversationId }, // Metadata only if existing conversation
        (event, data) => {
          const receivedId = eventString(data);
          if (event === 'images') {
            // El gateway guardó la respuesta y manda su id real: las fotos se pegan al mensaje
            // que ya está en pantalla, sin volver a pedir la conversación.
            const payload = data as {
              conversationId?: string;
              messageId?: string;
              images?: { caption?: string }[];
            };
            if (payload?.conversationId && payload.messageId && payload.images?.length) {
              const source = {
                conversationId: payload.conversationId,
                messageId: payload.messageId,
              };
              const captions = payload.images.map((image) => image.caption ?? '');
              setMessages((prev) => {
                const last = prev[prev.length - 1];
                if (!last || last.role !== 'assistant') return prev;
                return [...prev.slice(0, -1), { ...last, images: captions, imagesSource: source }];
              });
              setTimeout(scrollToBottom, 50);
            }
            return;
          }
          if (event === 'conversation_id' && receivedId) {
            // Si es una conversacion nueva (ID recibido != ID actual URL)
            if (receivedId !== conversationId) {
              pendingConversationId.current = receivedId;

              // Migrar borrador si venimos de 'new'
              if (isNewConversation) {
                migrateDraft(receivedId);
              }
            }

            // Limpiar borrador después de confirmación del backend
            clearDraft();
          }
        },
        isNewConversation ? undefined : conversationId, // Para que el hook invalide el query al terminar
      );
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  if (isLoadingWorkflow) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="animate-spin text-text-tertiary" size={32} />
      </div>
    );
  }

  const isEmpty = messages.length === 0;
  /**
   * Con la conversación vacía el encabezado muestra el nombre del workflow, no un asunto:
   * ahí el relieve de campo editable prometería renombrar algo que no es el título. El
   * click sigue haciendo lo mismo que antes, solo se calla el relieve.
   */
  const isTopicEditable = canUpdate && !isEmpty;

  return (
    <PermissionGuard permissions="conversations:read" redirect={true} fallbackRoute="/dashboard">
      <div className="relative flex h-full flex-col bg-surface">
        {/* Header */}
        <div>
          <AnimatePresence initial={false}>
            {!isHeaderCollapsed && (
              <motion.div
                key="header"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{
                  height: { duration: 0.45, ease: [0.4, 0, 0.2, 1] },
                  opacity: { duration: 0.38, ease: 'easeInOut' },
                }}
                className="overflow-hidden"
              >
                <div className="flex items-center justify-between border-b border-border bg-surface px-3 py-3 lg:px-6 lg:py-4">
                  <div className="flex min-w-0 items-center gap-2 lg:gap-4">
                    <button
                      onClick={() => router.back()}
                      className="-ml-2 rounded-lg p-2 text-text-tertiary transition-colors hover:bg-surface-secondary"
                    >
                      <ArrowLeft size={20} />
                    </button>
                    <div className="min-w-0">
                      {/* Sin etiqueta "Asunto": siempre es el mismo texto y solo agregaba
                          altura. El hueco con sombra interior al pasar por encima basta
                          para saber que el título se edita. */}
                      {isEditing ? (
                        <input
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              if (renameValue.trim()) {
                                updateConversation.mutate(
                                  { id: conversationId, data: { title: renameValue } },
                                  {
                                    onSuccess: () => setIsEditing(false),
                                  },
                                );
                              } else {
                                setIsEditing(false);
                              }
                            } else if (e.key === 'Escape') {
                              setRenameValue(conversationData?.title || '');
                              setIsEditing(false);
                            }
                          }}
                          onBlur={() => {
                            if (renameValue.trim() && renameValue !== conversationData?.title) {
                              updateConversation.mutate(
                                { id: conversationId, data: { title: renameValue } },
                                {
                                  onSuccess: () => setIsEditing(false),
                                },
                              );
                            } else {
                              setIsEditing(false);
                            }
                          }}
                          autoFocus
                          className="-mx-2 w-[calc(100%+1rem)] min-w-[200px] rounded-lg border border-border-hover bg-surface-secondary px-2 py-1 text-lg font-bold text-text-primary shadow-[inset_0_1px_3px_var(--shadow-sm)] outline-none"
                        />
                      ) : (
                        <h1
                          onClick={() => {
                            if (canUpdate) {
                              setRenameValue(conversationData?.title || '');
                              setIsEditing(true);
                            }
                          }}
                          className={`group/topic -mx-2 flex items-center gap-2 rounded-lg border border-transparent px-2 py-1 text-base font-bold text-text-primary lg:text-lg ${
                            isTopicEditable
                              ? 'cursor-text transition-all duration-200 hover:border-border hover:bg-surface-secondary hover:shadow-[inset_0_1px_3px_var(--shadow-sm)]'
                              : ''
                          }`}
                          data-tooltip={canUpdate ? t('editNameTitle') : undefined}
                        >
                          <span className="truncate">
                            {isEmpty
                              ? workflow?.name
                              : conversationData?.title || t('newConversation')}
                          </span>
                          {isTopicEditable && (
                            <Pencil
                              size={12}
                              className="shrink-0 text-text-tertiary opacity-0 transition-opacity group-hover/topic:opacity-100"
                            />
                          )}
                        </h1>
                      )}
                      {/* El motivo de seguimiento va en la misma línea que el canal, no en
                          una propia: el encabezado no crece cuando la conversación lo tiene. */}
                      <p className="max-w-[180px] truncate text-xs text-text-tertiary lg:max-w-2xl">
                        {isEmpty ? (
                          workflow?.description || t('interactiveTester')
                        ) : (
                          <span className="flex min-w-0 items-center gap-2">
                            <span className="shrink-0 font-medium text-text-secondary">
                              {workflow?.name}
                            </span>
                            {conversationData && (
                              <ConversationChannelMeta
                                channel={conversationData.channel}
                                endUserPhoneNumber={conversationData.endUserPhoneNumber}
                                endUserName={conversationData.endUserName}
                                messengerPageName={conversationData.messengerPageName}
                                size="sm"
                                showChannel={false}
                              />
                            )}
                            {conversationData?.needsFollowUp && conversationData.followUpReason && (
                              <span
                                className="min-w-0 truncate text-[var(--info-text-adaptive)]"
                                data-tooltip={conversationData.followUpReason}
                              >
                                · {conversationData.followUpReason}
                              </span>
                            )}
                          </span>
                        )}
                      </p>
                    </div>
                  </div>

                  {/* Status Indicator & Actions */}
                  <div className="flex shrink-0 items-center gap-1.5 lg:gap-3">
                    {/* User Badge - Relocated here */}
                    {user && (
                      <div className="hidden items-center gap-2 rounded-full border border-border bg-surface-secondary px-3 py-1.5 lg:flex">
                        <User size={14} className="text-text-tertiary" />
                        <span className="max-w-[100px] truncate text-xs font-medium text-text-secondary">
                          {user.name}
                        </span>
                      </div>
                    )}

                    {/* Status & HITL Controls (Only for external users) */}
                    {conversationData && (
                      <div className="mr-1 flex items-center gap-1 border-r border-border pr-2 lg:mr-2 lg:gap-2 lg:pr-4">
                        {/* HITL Toggle */}
                        {!conversationData.userId && (
                          <PermissionGuard permissions="conversations:update">
                            <button
                              onClick={() => setIsHitlConfirmOpen(true)}
                              disabled={updateConversation.isPending}
                              className={`flex items-center gap-1.5 rounded-full px-2 py-1.5 text-xs font-medium transition-colors lg:px-3 ${
                                conversationData.isHumanInTheLoop
                                  ? 'border border-warning-600 text-warning-600 hover:bg-[color-mix(in_srgb,var(--warning-500)_10%,transparent)]'
                                  : 'bg-surface-secondary text-text-tertiary hover:bg-surface-elevated'
                              }`}
                              data-tooltip={
                                conversationData.isHumanInTheLoop
                                  ? t('reactivateAIHint')
                                  : t('takeControlHint')
                              }
                            >
                              <User size={13} className="shrink-0" />
                              <span className="hidden lg:inline">
                                {conversationData.isHumanInTheLoop
                                  ? t('manualMode')
                                  : t('takeControl')}
                              </span>
                            </button>
                          </PermissionGuard>
                        )}

                        {/* Eventos programados: seguimientos y recordatorios del agente o del
                            equipo. VIEWER los ve; OWNER y ADMIN los gestionan. Sin la
                            herramienta en el workflow no se ofrece, salvo que ya haya eventos
                            que ver (de antes de quitarla). */}
                        {(conversationData.scheduledEventsEnabled ||
                          conversationEvents.length > 0) && (
                          <PermissionGuard permissions="scheduled_events:read">
                            <button
                              onClick={() => setIsEventsOpen(true)}
                              className={`flex items-center gap-1.5 rounded-full px-2 py-1.5 text-xs font-medium transition-colors lg:px-3 ${
                                liveEventsCount > 0
                                  ? 'border border-accent text-accent hover:bg-[color-mix(in_srgb,var(--accent)_10%,transparent)]'
                                  : 'bg-surface-secondary text-text-tertiary hover:bg-surface-elevated'
                              }`}
                              data-tooltip={tEvents('headerButtonTitle')}
                            >
                              <CalendarClock size={13} className="shrink-0" />
                              <span className="hidden lg:inline">{tEvents('headerButton')}</span>
                              {liveEventsCount > 0 && <span>{liveEventsCount}</span>}
                            </button>
                          </PermissionGuard>
                        )}

                        {/* Seguimiento: se levanta solo desde el workflow, pero el
                            boton va siempre visible para poder apagarlo cuando ya se
                            atendio — y volver a prenderlo si se apago por error. */}
                        <PermissionGuard permissions="conversations:update">
                          <button
                            onClick={() =>
                              updateConversation.mutate({
                                id: conversationId,
                                data: { needsFollowUp: !conversationData.needsFollowUp },
                              })
                            }
                            disabled={updateConversation.isPending}
                            className={`flex items-center gap-1.5 rounded-full px-2 py-1.5 text-xs font-medium transition-colors lg:px-3 ${
                              conversationData.needsFollowUp
                                ? 'border border-info-600 text-info-600 hover:bg-[color-mix(in_srgb,var(--info)_10%,transparent)]'
                                : 'bg-surface-secondary text-text-tertiary hover:bg-surface-elevated'
                            }`}
                            data-tooltip={
                              conversationData.needsFollowUp
                                ? t('clearFollowUp')
                                : t('markFollowUp')
                            }
                          >
                            <BellRing size={13} className="shrink-0" />
                            <span className="hidden lg:inline">{t('statusNeedsFollowUp')}</span>
                          </button>
                        </PermissionGuard>

                        {/* Bloquear contacto: solo en conversaciones externas — un compañero de
                            equipo no es un contacto que se pueda bloquear. */}
                        {!conversationData.userId && conversationData.endUserId && (
                          <PermissionGuard permissions="end_users:block">
                            <button
                              onClick={() =>
                                isContactBlocked
                                  ? unblockEndUser.mutate(conversationData.endUserId as string)
                                  : setIsBlockOpen(true)
                              }
                              disabled={unblockEndUser.isPending}
                              className={`flex items-center gap-1.5 rounded-full px-2 py-1.5 text-xs font-medium transition-colors lg:px-3 ${
                                isContactBlocked
                                  ? 'border border-danger-600 text-danger hover:bg-[color-mix(in_srgb,var(--danger-500)_10%,transparent)]'
                                  : 'bg-surface-secondary text-text-tertiary hover:bg-surface-elevated'
                              }`}
                              data-tooltip={isContactBlocked ? t('unblockTitle') : t('blockTitle')}
                            >
                              <ShieldBan size={13} className="shrink-0" />
                              <span className="hidden lg:inline">
                                {isContactBlocked ? t('blocked') : t('block')}
                              </span>
                            </button>
                          </PermissionGuard>
                        )}

                        {/* Status Toggle (Simple Open/Close for now) */}
                        <PermissionGuard permissions="conversations:update">
                          <button
                            onClick={() => {
                              // Reabrir no destruye nada, así que solo el cierre confirma.
                              if (conversationData.status === 'CLOSED') {
                                updateConversation.mutate({
                                  id: conversationId,
                                  data: { status: 'ACTIVE' },
                                });
                                return;
                              }
                              setIsCloseConfirmOpen(true);
                            }}
                            disabled={updateConversation.isPending}
                            data-tooltip={
                              conversationData.status === 'CLOSED' ? t('reopenTitle') : t('closeTitle')
                            }
                            className={`flex items-center gap-1.5 rounded-full border px-2 py-1.5 text-xs font-medium shadow-sm transition-all lg:px-3 ${
                              conversationData.status === 'CLOSED'
                                ? 'border-border bg-surface-secondary text-text-secondary hover:bg-surface-elevated'
                                : 'border-success-600 text-success-600 hover:bg-[color-mix(in_srgb,var(--success-500)_10%,transparent)]'
                            }`}
                          >
                            {conversationData.status === 'CLOSED' ? (
                              <>
                                <RefreshCw size={14} />
                                <span className="hidden lg:inline">{t('reopen')}</span>
                              </>
                            ) : (
                              <>
                                <Archive size={14} />
                                <span className="hidden lg:inline">{t('close')}</span>
                              </>
                            )}
                          </button>
                        </PermissionGuard>
                      </div>
                    )}

                    {/* Additional Actions */}
                    {!isNewConversation && (
                      <div className="flex items-center gap-1">
                        <PermissionGuard permissions="conversations:delete">
                          <button
                            onClick={() => setIsDeleteOpen(true)}
                            disabled={deleteConversation.isPending}
                            className="hover:bg-danger-500/10 rounded-full p-2 text-text-tertiary transition-colors hover:text-danger"
                            data-tooltip={t('deleteTitle')} aria-label={t('deleteTitle')}
                          >
                            {deleteConversation.isPending ? (
                              <Loader2 size={18} className="animate-spin" />
                            ) : (
                              <Trash2 size={18} />
                            )}
                          </button>
                        </PermissionGuard>
                      </div>
                    )}

                    {isStreaming && !isExternalUser ? (
                      <div className="flex items-center gap-1.5 px-2 py-1.5 text-xs font-medium text-[var(--success-text-adaptive)]">
                        <Loader2 size={12} className="animate-spin" />
                        <span className="hidden lg:inline">{t('generating')}</span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 px-2 py-1.5 text-xs font-medium text-text-tertiary">
                        <div className="h-1.5 w-1.5 rounded-full bg-current" />
                        <span className="hidden lg:inline">{t('ready')}</span>
                      </div>
                    )}
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Chat Area */}
        <div onScroll={handleChatScroll} className="relative flex-1 overflow-y-auto p-6 pb-36">
          {/* Empty State */}
          <AnimatePresence>
            {isEmpty && (
              <motion.div
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.3 }}
                className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center pb-32"
              >
                <div className="relative mb-6 h-24 w-24 animate-pulse">
                  <Image
                    src="/favicon.svg"
                    alt="Tesseract"
                    fill
                    className="object-contain [filter:var(--logo-filter)]"
                  />
                </div>
                <h3 className="max-w-sm text-center text-xl font-medium text-text-tertiary">
                  {t('startConversationWith')} <br />
                  <span className="font-bold text-text-secondary">{workflow?.name}</span>
                </h3>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Messages List */}
          <div className="mx-auto max-w-6xl space-y-6">
            {messages.map((msg, index) => {
              const isRightSide = isExternalUser ? msg.role === 'assistant' : msg.role === 'user';

              return (
                <motion.div
                  key={msg.id || index}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className={`flex ${isRightSide ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`flex max-w-[80%] gap-4 ${isRightSide ? 'flex-row-reverse' : 'flex-row'}`}
                  >
                    {/* Avatar */}
                    <div
                      className={`mt-1 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full ${
                        msg.role === 'user' ? 'bg-accent text-text-inverse' : 'bg-transparent'
                      }`}
                    >
                      {msg.role === 'user' ? (
                        <User size={16} strokeWidth={2.5} />
                      ) : (
                        <div
                          className={`relative h-6 w-6 ${
                            isStreaming && index === messages.length - 1 && msg.role === 'assistant'
                              ? 'animate-spin'
                              : ''
                          }`}
                        >
                          <Image
                            src="/favicon.svg"
                            alt="AI"
                            fill
                            className="object-contain [filter:var(--logo-filter)]"
                          />
                        </div>
                      )}
                    </div>

                    {/* Content */}
                    <div className={`flex flex-col ${isRightSide ? 'items-end' : 'items-start'}`}>
                      <div
                        className={`px-5 py-3.5 text-base leading-7 ${
                          msg.role === 'user'
                            ? 'rounded-[2rem] bg-surface-message text-text-primary'
                            : 'bg-transparent px-0 py-0 text-text-primary'
                        }`}
                      >
                        {msg.role === 'user' ? (
                          <span className="whitespace-pre-wrap">{msg.content}</span>
                        ) : (
                          <div className="prose prose-base max-w-none break-words text-text-primary [&>code]:rounded-md [&>code]:bg-surface-secondary [&>code]:px-1.5 [&>code]:py-0.5 [&>p:last-child]:mb-0 [&>p]:mb-4 [&>pre]:rounded-xl [&>pre]:bg-surface-secondary [&>pre]:p-4">
                            <ReactMarkdown
                              remarkPlugins={[remarkGfm]}
                              components={{
                                table: ({ node: _node, ...props }) => (
                                  <div className="my-4 overflow-x-auto rounded-lg border border-border">
                                    <table
                                      className="w-full border-collapse text-left text-text-primary"
                                      {...props}
                                    />
                                  </div>
                                ),
                                thead: ({ node: _node, ...props }) => (
                                  <thead
                                    className="border-b border-border bg-surface-secondary text-text-primary"
                                    {...props}
                                  />
                                ),
                                th: ({ node: _node, ...props }) => (
                                  <th
                                    className="p-3 text-sm font-semibold text-text-primary"
                                    {...props}
                                  />
                                ),
                                td: ({ node: _node, ...props }) => (
                                  <td
                                    className="border-b border-border p-3 text-sm text-text-primary last:border-0"
                                    {...props}
                                  />
                                ),
                              }}
                            >
                              {msg.interactive ? msg.interactive.body : msg.content}
                            </ReactMarkdown>
                          </div>
                        )}
                        {/* Fuera del bloque `prose`, que les pondría viñetas y márgenes. */}
                        {msg.interactive && <WhatsappOptionsPreview interactive={msg.interactive} />}
                        {msg.images && (
                          <CatalogImagesPreview
                            imageUrl={conversationImageUrl(
                              msg.imagesSource?.conversationId ?? conversationId,
                              msg.imagesSource?.messageId ?? msg.id,
                            )}
                            captions={msg.images}
                          />
                        )}
                      </div>
                      {msg.timestamp && (
                        <span
                          className={`mt-2 text-[10px] text-text-tertiary ${isRightSide ? 'mr-2' : 'ml-0'}`}
                        >
                          {msg.timestamp}
                        </span>
                      )}
                    </div>
                  </div>
                </motion.div>
              );
            })}
            {/* Thinking placeholder — visible mientras isStreaming y aún no hay tokens */}
            <AnimatePresence>
              {isStreaming && !streamContent && !isExternalUser && (
                <motion.div
                  key="thinking-placeholder"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.2 }}
                  className="flex justify-start"
                >
                  <div className="flex max-w-[80%] gap-4">
                    {/* Logo girando */}
                    <div className="mt-1 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-transparent">
                      <div className="relative h-6 w-6 animate-spin">
                        <Image
                          src="/favicon.svg"
                          alt="AI"
                          fill
                          className="object-contain [filter:var(--logo-filter)]"
                        />
                      </div>
                    </div>

                    {/* Texto ciclando */}
                    <div className="flex items-center gap-1.5 py-3 text-base text-text-tertiary">
                      <AnimatePresence mode="wait">
                        <motion.span
                          key={thinkingIndex}
                          initial={{ opacity: 0, y: 4 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -4 }}
                          transition={{ duration: 0.25 }}
                        >
                          {THINKING_WORDS[thinkingIndex]}
                        </motion.span>
                      </AnimatePresence>
                      <span className="flex gap-0.5">
                        <span className="animate-bounce [animation-delay:0ms]">.</span>
                        <span className="animate-bounce [animation-delay:150ms]">.</span>
                        <span className="animate-bounce [animation-delay:300ms]">.</span>
                      </span>
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <div ref={messagesEndRef} />
          </div>
        </div>

        {/* Input Area */}
        <div className="pointer-events-none absolute bottom-0 left-0 z-20 w-full">
          <div className="w-full bg-gradient-to-t from-surface via-surface to-transparent px-4 pb-6 pt-10">
            <div className="pointer-events-auto relative mx-auto max-w-4xl">
              {/* Error Alert */}
              {error && (
                // Los colores semánticos son `var(--danger-*)` y Tailwind 3 no genera los
                // modificadores de opacidad (`border-danger-500/20` sale vacío y cae al borde
                // por defecto, blanco en oscuro). color-mix da el mismo tinte en ambos temas.
                <div className="mb-4 flex items-start gap-3 rounded-xl border border-[color-mix(in_srgb,var(--danger-500)_40%,transparent)] bg-[color-mix(in_srgb,var(--danger-500)_10%,transparent)] p-3">
                  <AlertCircle className="mt-0.5 flex-shrink-0 text-danger" size={18} />
                  <div className="text-sm text-danger-600">
                    <p className="font-medium">{t('sendError')}</p>
                    {/* Error de suscripción inactiva/vencida — antes de créditos: un 403 por
                        falta de suscripción no es un problema de saldo, y decirle "compra
                        créditos" sería engañoso cuando lo que necesita es reactivar su plan. */}
                    {error?.message?.includes('No active subscription') ||
                    error?.message?.includes('Subscription canceled') ||
                    error?.message?.includes('grace period has expired') ? (
                      <p className="opacity-90">
                        {t('subscriptionInactive')}{' '}
                        <Link
                          href="/billing"
                          className="font-semibold underline underline-offset-2 hover:opacity-75"
                        >
                          {t('goToBilling')}
                        </Link>
                      </p>
                    ) : error?.statusCode === 403 ||
                      error?.message?.includes('Insufficient credits') ? (
                      <p className="opacity-90">
                        {t('insufficientCredits')}{' '}
                        <Link
                          href="/billing"
                          className="font-semibold underline underline-offset-2 hover:opacity-75"
                        >
                          {t('buyCredits')}
                        </Link>
                      </p>
                    ) : (
                      <p className="opacity-90">
                        {/* Error de Workflow Pausado (Conflict) o Inactivo (Bad Request) */}
                        {error?.errorCode === 'WORKFLOW_2005' ||
                        error?.message?.includes('paused') ||
                        error?.message?.includes('Conflict') ||
                        error?.errorCode === 'WORKFLOW_2003' ||
                        error?.message?.includes('inactivo') ||
                        error?.message?.includes('Bad Request')
                          ? t('workflowPaused')
                          : error?.message || t('unexpectedError')}
                      </p>
                    )}
                  </div>
                </div>
              )}

              <div
                className={`flex items-end gap-2 rounded-[26px] border border-border bg-surface-chat p-2 pl-4 shadow-sm transition-shadow focus-within:shadow-md ${
                  isInputLocked ? 'cursor-not-allowed opacity-50' : ''
                }`}
              >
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
                      ref={textareaRef}
                      value={input}
                      onChange={(e) => setInput(e.target.value)}
                      onKeyDown={handleKeyDown}
                      placeholder={
                        channelName
                          ? t('channelReplyBlocked', { channel: channelName })
                          : conversationData && !conversationData.userId
                            ? conversationData.isHumanInTheLoop
                              ? t('writeResponse')
                              : t('takeControlToRespond')
                            : t('sendMessagePlaceholder', { name: workflow?.name ?? '' })
                      }
                      className="scrollbar-hide max-h-[120px] min-h-[44px] flex-1 resize-none overflow-y-auto bg-transparent py-3 text-[15px] leading-relaxed text-text-primary outline-none placeholder:text-input-placeholder disabled:cursor-not-allowed md:max-h-[280px]"
                      autoFocus
                      disabled={
                        isInputLocked ||
                        (!!error &&
                          (error?.errorCode === 'WORKFLOW_2005' ||
                            error?.message?.includes('paused') ||
                            error?.message?.includes('Conflict') ||
                            error?.errorCode === 'WORKFLOW_2003' ||
                            error?.message?.includes('inactivo') ||
                            error?.message?.includes('Bad Request')))
                      }
                    />
                    <button
                      type="button"
                      onClick={dictation.start}
                      data-tooltip={tDictation('startTitle')}
                      aria-label={tDictation('startTitle')}
                      disabled={isStreaming || isInputLocked}
                      className="mb-1 flex-shrink-0 rounded-full p-2 text-text-secondary transition-colors hover:bg-surface-secondary hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-30"
                    >
                      <Mic size={18} />
                    </button>
                    <button
                      onClick={handleSend}
                      disabled={
                        isInputLocked ||
                        !input.trim() ||
                        isStreaming ||
                        (!!error &&
                          (error?.errorCode === 'WORKFLOW_2005' ||
                            error?.message?.includes('paused') ||
                            error?.message?.includes('Conflict') ||
                            error?.errorCode === 'WORKFLOW_2003' ||
                            error?.message?.includes('inactivo') ||
                            error?.message?.includes('Bad Request')))
                      }
                      className="mb-1 mr-1 flex-shrink-0 rounded-full bg-accent p-2 text-text-inverse transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-20"
                    >
                      {isStreaming ? (
                        <Loader2 size={18} className="animate-spin" />
                      ) : (
                        <Send size={18} />
                      )}
                    </button>
                  </>
                )}
              </div>
              <div className="mt-2 text-center">
                <p className="text-[10px] text-text-tertiary">
                  {channelName
                    ? t('channelReplyBlockedHint', { channel: channelName })
                    : t('aiDisclaimer')}
                </p>
              </div>
            </div>
          </div>

          {/* Delete Modal */}
          <Modal
            isOpen={isDeleteOpen}
            onClose={() => setIsDeleteOpen(false)}
            title={t('deleteTitle')}
          >
            <div className="space-y-4">
              <p className="text-text-secondary">{t('deleteConfirmDesc')}</p>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  onClick={() => setIsDeleteOpen(false)}
                  className="rounded-full px-4 py-2 text-sm font-medium text-text-secondary transition-colors hover:bg-surface-secondary"
                >
                  {t('cancelButton')}
                </button>
                <button
                  onClick={() => {
                    deleteConversation.mutate(conversationId, {
                      onSuccess: () => {
                        setIsDeleteOpen(false);
                        router.push('/conversations');
                      },
                    });
                  }}
                  disabled={deleteConversation.isPending}
                  className="flex items-center gap-2 rounded-full bg-danger px-4 py-2 text-sm font-medium text-brand-white transition-all hover:bg-danger-600 disabled:opacity-50"
                >
                  {deleteConversation.isPending && <Loader2 size={14} className="animate-spin" />}
                  {t('deleteButton')}
                </button>
              </div>
            </div>
          </Modal>

          {/* Tomar el control / devolvérselo a la IA.
              Confirma en los dos sentidos, y no solo al tomar el control: reactivar la IA es
              el movimiento más delicado de los dos, porque el bot vuelve a hablar solo con
              alguien a quien estaba atendiendo una persona. */}
          <Modal
            isOpen={isHitlConfirmOpen}
            onClose={() => setIsHitlConfirmOpen(false)}
            title={
              conversationData?.isHumanInTheLoop ? t('reactivateAITitle') : t('takeControlTitle')
            }
          >
            <div className="space-y-4">
              <p className="text-text-secondary">
                {conversationData?.isHumanInTheLoop
                  ? t('reactivateAIConfirmDesc')
                  : t('takeControlConfirmDesc')}
              </p>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  onClick={() => setIsHitlConfirmOpen(false)}
                  className="rounded-full px-4 py-2 text-sm font-medium text-text-secondary transition-colors hover:bg-surface-secondary"
                >
                  {t('cancelButton')}
                </button>
                <button
                  onClick={() =>
                    updateConversation.mutate(
                      {
                        id: conversationId,
                        data: { isHumanInTheLoop: !conversationData?.isHumanInTheLoop },
                      },
                      { onSuccess: () => setIsHitlConfirmOpen(false) },
                    )
                  }
                  disabled={updateConversation.isPending}
                  className="flex items-center gap-2 rounded-full bg-accent px-4 py-2 text-sm font-medium text-text-inverse transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {updateConversation.isPending && <Loader2 size={14} className="animate-spin" />}
                  {conversationData?.isHumanInTheLoop ? t('reactivateAI') : t('takeControl')}
                </button>
              </div>
            </div>
          </Modal>

          {/* Cerrar conversación */}
          <Modal
            isOpen={isCloseConfirmOpen}
            onClose={() => setIsCloseConfirmOpen(false)}
            title={t('closeTitle')}
          >
            <div className="space-y-4">
              <p className="text-text-secondary">{t('closeConfirmDesc')}</p>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  onClick={() => setIsCloseConfirmOpen(false)}
                  className="rounded-full px-4 py-2 text-sm font-medium text-text-secondary transition-colors hover:bg-surface-secondary"
                >
                  {t('cancelButton')}
                </button>
                <button
                  onClick={() =>
                    updateConversation.mutate(
                      { id: conversationId, data: { status: 'CLOSED' } },
                      {
                        onSuccess: () => setIsCloseConfirmOpen(false),
                        // Con eventos programados vivos el gateway rechaza el cierre (409): se
                        // explica y se abren los eventos para que puedan eliminarse.
                        onError: (error: unknown) => {
                          if (toApiError(error).response?.status === 409) {
                            toast.error(tEvents('closeBlocked'));
                            setIsCloseConfirmOpen(false);
                            setIsEventsOpen(true);
                          }
                        },
                      },
                    )
                  }
                  disabled={updateConversation.isPending}
                  className="flex items-center gap-2 rounded-full bg-accent px-4 py-2 text-sm font-medium text-text-inverse transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {updateConversation.isPending && <Loader2 size={14} className="animate-spin" />}
                  {t('close')}
                </button>
              </div>
            </div>
          </Modal>

          <ConversationEventsModal
            conversationId={conversationId}
            isOpen={isEventsOpen}
            onClose={() => setIsEventsOpen(false)}
            canManage={canManageEvents}
            isClosed={conversationData?.status === 'CLOSED'}
            toolEnabled={conversationData?.scheduledEventsEnabled ?? false}
            timezone={conversationData?.timezone ?? DEFAULT_TIMEZONE}
          />

          <BlockContactModal
            endUserId={isBlockOpen ? (conversationData?.endUserId ?? null) : null}
            contactLabel={
              conversationData?.endUserName || conversationData?.endUserPhoneNumber || ''
            }
            onClose={() => setIsBlockOpen(false)}
          />
        </div>
      </div>
    </PermissionGuard>
  );
}
