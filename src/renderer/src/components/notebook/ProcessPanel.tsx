import { useState, useEffect, useRef, useCallback, ReactElement } from 'react'
import {
  Send,
  StopCircle,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Filter,
  X,
  Volume2,
  VolumeX
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useChatStore } from '../../store/chatStore'
import { useNotebookStore } from '../../store/notebookStore'
import { useTtsStore } from '../../store/ttsStore'
import MessageList from './chat/MessageList'
import NotebookSummaryCard from './chat/NotebookSummaryCard'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Textarea } from '../ui/textarea'
import { Card } from '../ui/card'
import { PanelHeader } from '../ui/panel-header'
import { hasOpenDialog, requestChatInputFocus, type ChatFocusIntent } from './chat/chatInputFocus'

interface ProcessPanelProps {
  onToggleLeft?: () => void
  onToggleRight?: () => void
  isLeftCollapsed?: boolean
  isRightCollapsed?: boolean
}

export default function ProcessPanel({
  onToggleLeft,
  onToggleRight,
  isLeftCollapsed = false,
  isRightCollapsed = false
}: ProcessPanelProps = {}): ReactElement {
  const { t } = useTranslation('ui')
  const [input, setInput] = useState('')
  const [isComposing, setIsComposing] = useState(false)
  const [apiReady, setApiReady] = useState(false)
  const {
    currentSession,
    messages,
    isNotebookStreaming,
    sendMessage,
    abortMessage,
    ragScope,
    setRagScope
  } = useChatStore()
  const { currentNotebook, updateNotebook } = useNotebookStore()
  const ttsAutoRead = useTtsStore((state) => state.autoRead)
  const ttsBaseUrl = useTtsStore((state) => state.baseUrl)
  const setTtsAutoRead = useTtsStore((state) => state.setAutoRead)
  const stopTts = useTtsStore((state) => state.stop)
  const ttsConfigured = Boolean(ttsBaseUrl.trim())
  let ttsToggleLabel = t('ttsEnable')
  if (!ttsConfigured) ttsToggleLabel = t('ttsNotConfigured')
  else if (ttsAutoRead) ttsToggleLabel = t('ttsDisable')

  const ragScopeLabel = ragScope
    ? [
        ragScope.sectionPath?.length ? `Mục: ${ragScope.sectionPath.join(' › ')}` : '',
        ragScope.pageRange
          ? ragScope.pageRange.from === ragScope.pageRange.to
            ? `Trang ${ragScope.pageRange.from}`
            : `Trang ${ragScope.pageRange.from}-${ragScope.pageRange.to}`
          : '',
        !ragScope.sectionPath?.length && !ragScope.pageRange && ragScope.documentIds?.length
          ? `Tài liệu đã chọn (${ragScope.documentIds.length})`
          : ''
      ]
        .filter(Boolean)
        .join(' · ')
    : ''

  const [editingTitle, setEditingTitle] = useState('')
  const [isEditingTitle, setIsEditingTitle] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const lastCompositionEndAtRef = useRef(0)

  const currentNotebookId = currentSession?.notebookId
  const isCurrentNotebookStreaming = currentNotebookId
    ? isNotebookStreaming(currentNotebookId)
    : false
  const canSend = currentSession && !isCurrentNotebookStreaming && input.trim() && apiReady
  const canStop = currentSession && isCurrentNotebookStreaming

  const focusFrameRef = useRef<number | null>(null)

  // Delay focus to the next paint so disabled/loading states and Radix focus
  // restoration have settled before the guard runs.
  const focusAfterFrame = useCallback((intent: ChatFocusIntent) => {
    if (focusFrameRef.current !== null) {
      cancelAnimationFrame(focusFrameRef.current)
    }
    focusFrameRef.current = requestAnimationFrame(() => {
      focusFrameRef.current = null
      requestChatInputFocus(textareaRef.current, intent)
    })
  }, [])

  useEffect(() => {
    return () => {
      if (focusFrameRef.current !== null) {
        cancelAnimationFrame(focusFrameRef.current)
      }
    }
  }, [])

  // Entering or switching a notebook puts the caret in the composer.
  useEffect(() => {
    if (!currentSession?.id || !apiReady) return
    focusAfterFrame('session-ready')
  }, [currentSession?.id, apiReady, focusAfterFrame])

  // A streamed reply disables the composer; restore focus when it re-enables.
  const wasStreamingRef = useRef(isCurrentNotebookStreaming)
  useEffect(() => {
    const wasStreaming = wasStreamingRef.current
    wasStreamingRef.current = isCurrentNotebookStreaming
    if (wasStreaming && !isCurrentNotebookStreaming) {
      focusAfterFrame('stream-complete')
    }
  }, [isCurrentNotebookStreaming, focusAfterFrame])

  // Alt-tabbing back should not require a click when nothing else is edited.
  useEffect(() => {
    const handleWindowFocus = (): void => {
      focusAfterFrame('window-focus')
    }
    window.addEventListener('focus', handleWindowFocus)
    return () => {
      window.removeEventListener('focus', handleWindowFocus)
    }
  }, [focusAfterFrame])

  // Radix restores focus to the trigger on close; wait two frames, then apply
  // the same guard so an input or another dialog still wins.
  useEffect(() => {
    let wasOpen = hasOpenDialog()
    let firstFrame = 0
    let secondFrame = 0

    const observer = new MutationObserver(() => {
      const isOpen = hasOpenDialog()
      if (wasOpen && !isOpen) {
        firstFrame = requestAnimationFrame(() => {
          secondFrame = requestAnimationFrame(() => {
            focusAfterFrame('dialog-close')
          })
        })
      }
      wasOpen = isOpen
    })

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-state']
    })

    return () => {
      observer.disconnect()
      cancelAnimationFrame(firstFrame)
      cancelAnimationFrame(secondFrame)
    }
  }, [focusAfterFrame])

  const handleChatPanelClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement
    if (
      target.closest(
        'button, a, input, textarea, select, [contenteditable="true"], [role="button"], [role="link"], [role="menuitem"], [role="dialog"], [role="alertdialog"]'
      )
    ) {
      return
    }
    focusAfterFrame('panel-click')
  }

  // Check whether the external API is configured.
  const checkApiConfig = async (): Promise<void> => {
    try {
      const config = await window.api.api.getConfig()
      // Only the endpoint is configuration; the external server owns the model.
      setApiReady(Boolean(config.baseUrl))
    } catch (error) {
      console.error('Failed to read API configuration:', error)
      setApiReady(false)
    }
  }

  // Add useEffect listeners
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void checkApiConfig()

    return window.api.api.onConfigChanged(() => {
      void checkApiConfig()
    })
  }, [])

  const handleSend = (): void => {
    if (!canSend) return

    // Non-streamed replies (for example grounded refusals) settle here; streamed
    // replies settle through the streaming-state effect above.
    void sendMessage(currentSession.id, input.trim())
      .catch(() => {
        // sendMessage already records its own failures; this only prevents an
        // unexpected rejection from escaping the fire-and-forget call.
      })
      .finally(() => {
        focusAfterFrame('send-complete')
      })
    setInput('')
  }

  const handleStop = async (): Promise<void> => {
    if (!canStop || !currentNotebookId) return
    await abortMessage(currentNotebookId)
  }

  const handleToggleTts = (): void => {
    if (ttsAutoRead) stopTts()
    void setTtsAutoRead(!ttsAutoRead)
  }

  // Use a ref to store the handleSend function reference and avoid re-registering listeners often
  const handleSendRef = useRef<() => void>(() => {})

  // Keep the ref pointing at the latest handleSend function
  useEffect(() => {
    handleSendRef.current = handleSend
  })

  // Listen for the send-message shortcut (registered only once)
  useEffect(() => {
    const handleSendShortcut = () => {
      handleSendRef.current()
    }

    window.addEventListener('shortcut:send-message', handleSendShortcut)

    return () => {
      window.removeEventListener('shortcut:send-message', handleSendShortcut)
    }
  }, [])

  // Auto-resize textarea based on content
  const adjustTextareaHeight = (): void => {
    const textarea = textareaRef.current
    if (!textarea) return

    // Reset height to auto to get the correct scrollHeight
    textarea.style.height = 'auto'

    // Calculate new height with min and max constraints
    const minHeight = 84 // ~3 rows
    const maxHeight = 280 // ~10 rows
    const newHeight = Math.min(Math.max(textarea.scrollHeight, minHeight), maxHeight)

    textarea.style.height = `${newHeight}px`
  }

  // Handle input change with auto-resize
  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>): void => {
    setInput(e.target.value)
    adjustTextareaHeight()
  }

  // Adjust height when input changes externally (e.g., after sending)
  useEffect(() => {
    adjustTextareaHeight()
  }, [input])

  const handleKeyDown = (e: React.KeyboardEvent): void => {
    // IME-safe: do not handle Enter while composition is active
    if (isComposing || (e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229) {
      return
    }

    // Some IME emit Enter right after compositionend; ignore this Enter
    if (Date.now() - lastCompositionEndAtRef.current < 250) {
      return
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (isCurrentNotebookStreaming) {
        void handleStop()
      } else {
        handleSend()
      }
    }
  }

  // Start editing title
  const handleStartEditTitle = (): void => {
    if (currentNotebook) {
      setEditingTitle(currentNotebook.title)
      setIsEditingTitle(true)
    }
  }

  // Save title
  const handleSaveTitle = async (): Promise<void> => {
    if (!currentNotebook || !editingTitle.trim()) {
      setIsEditingTitle(false)
      return
    }

    if (editingTitle.trim() !== currentNotebook.title) {
      try {
        await updateNotebook(currentNotebook.id, { title: editingTitle.trim() })
      } catch (error) {
        console.error('Failed to update Notebook title:', error)
      }
    }

    setIsEditingTitle(false)
  }

  // Cancel editing
  const handleCancelEditTitle = (): void => {
    setIsEditingTitle(false)
    setEditingTitle('')
  }

  // Title input box key handler
  const handleTitleKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Enter') {
      e.preventDefault()
      void handleSaveTitle()
    } else if (e.key === 'Escape') {
      handleCancelEditTitle()
    }
  }

  return (
    <Card className="relative flex flex-col rounded-xl border-0 overflow-hidden h-full mx-0 shadow-md">
      <PanelHeader
        draggable
        left={
          onToggleLeft && (
            <Button
              onClick={onToggleLeft}
              variant="ghost"
              size="icon"
              className="w-8 h-8 shrink-0"
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
              title={isLeftCollapsed ? 'Expand knowledge base' : 'Collapse knowledge base'}
            >
              {isLeftCollapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </Button>
          )
        }
        center={
          currentNotebook ? (
            isEditingTitle ? (
              <Input
                type="text"
                data-testid="notebook-title-input"
                value={editingTitle}
                onChange={(e) => setEditingTitle(e.target.value)}
                onBlur={handleSaveTitle}
                onKeyDown={handleTitleKeyDown}
                autoFocus
                className="text-sm font-medium bg-transparent border-0 text-center min-w-0 max-w-full p-0 h-auto focus-visible:ring-0 focus-visible:ring-offset-0"
                style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
              />
            ) : (
              <Button
                onClick={handleStartEditTitle}
                data-testid="notebook-title-button"
                variant="ghost"
                className="text-sm font-medium h-auto p-0"
                style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
                title={t('clickToEditTitle')}
              >
                {currentNotebook.title}
              </Button>
            )
          ) : (
            <span className="text-sm text-muted-foreground">{t('selectOrCreateNotebook')}</span>
          )
        }
        right={
          onToggleRight && (
            <Button
              onClick={onToggleRight}
              variant="ghost"
              size="icon"
              className="w-8 h-8 shrink-0"
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
              title={isRightCollapsed ? 'Expand notes' : 'Collapse notes'}
            >
              {isRightCollapsed ? (
                <PanelRightOpen className="w-4 h-4" />
              ) : (
                <PanelRightClose className="w-4 h-4" />
              )}
            </Button>
          )
        }
      />

      {/* Chat message area - absolutely positioned to fill the remaining space; the
          notebook summary card is embedded at the top for reading before chatting */}
      <div className="absolute top-14 bottom-0 left-0 right-0 overflow-hidden flex flex-col">
        <NotebookSummaryCard />
        <div className="flex-1 min-h-0" data-testid="chat-messages" onClick={handleChatPanelClick}>
          <MessageList messages={messages} />
        </div>
      </div>

      {/* Bottom gradient mask - independent of the message area to avoid stacking context issues */}
      <div
        className="absolute bottom-0 left-0 right-0 h-48 pointer-events-none rounded-b-xl z-10"
        style={{
          background:
            'linear-gradient(to bottom, transparent 0%, hsl(var(--card)) 40%, hsl(var(--card)) 100%)'
        }}
      />

      {/* Bottom input area - absolutely positioned and floating at the bottom */}
      <div className="absolute bottom-0 left-0 right-0 p-4 pointer-events-none shrink-0 z-20">
        <div className="relative bg-muted/95 backdrop-blur-md rounded-lg border border-border focus-within:ring-2 focus-within:ring-ring shadow-lg pointer-events-auto">
          {/* Phạm vi tri thức đang áp dụng cho lượt hỏi kế tiếp */}
          {ragScopeLabel && (
            <div className="flex items-center gap-2 px-3 pt-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 text-primary px-2 py-0.5 text-xs">
                <Filter className="w-3 h-3" />
                {ragScopeLabel}
              </span>
              <Button
                onClick={() => setRagScope(null)}
                variant="ghost"
                size="icon"
                className="w-5 h-5 text-muted-foreground"
                title="Bỏ phạm vi — hỏi trên toàn bộ sổ tay"
              >
                <X className="w-3 h-3" />
              </Button>
            </div>
          )}

          {/* Multi-line input */}
          <Textarea
            ref={textareaRef}
            data-testid="chat-input"
            value={input}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => setIsComposing(true)}
            onCompositionEnd={() => {
              setIsComposing(false)
              lastCompositionEndAtRef.current = Date.now()
            }}
            placeholder={
              !currentSession
                ? t('selectSession')
                : !apiReady
                  ? t('apiNotConfigured')
                  : t('inputMessage')
            }
            disabled={!currentSession || isCurrentNotebookStreaming || !apiReady}
            rows={1}
            className="w-full bg-transparent border-0 pl-4 pr-24 py-3 text-sm text-foreground placeholder-muted-foreground resize-none focus-visible:ring-0 focus-visible:ring-offset-0 overflow-y-auto min-h-[84px] max-h-[280px]"
          />

          {/* Auto-read toggle: turns speech for new answers on or off */}
          <Button
            onClick={handleToggleTts}
            disabled={!ttsConfigured}
            variant="ghost"
            size="icon"
            data-testid="tts-toggle"
            aria-pressed={ttsAutoRead}
            aria-label={ttsToggleLabel}
            title={ttsToggleLabel}
            className={`absolute right-12 bottom-3 w-8 h-8 rounded-full ${
              ttsAutoRead ? 'text-primary' : 'text-muted-foreground'
            }`}
          >
            {ttsAutoRead ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </Button>

          {/* Send/stop button - switches dynamically */}
          {isCurrentNotebookStreaming ? (
            // Stop button
            <Button
              onClick={handleStop}
              disabled={!canStop}
              title="Stop generating"
              variant="destructive"
              size="icon"
              className="absolute right-2 bottom-3 w-8 h-8 rounded-full"
            >
              <StopCircle className="w-4 h-4" />
            </Button>
          ) : (
            // Send button
            <Button
              onClick={handleSend}
              disabled={!canSend}
              title={!apiReady ? t('apiNotConfigured') : !currentSession ? t('selectSession') : ''}
              size="icon"
              className="absolute right-2 bottom-3 w-8 h-8 rounded-full"
            >
              <Send className="w-4 h-4" />
            </Button>
          )}
        </div>
      </div>
    </Card>
  )
}
