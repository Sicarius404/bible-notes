'use client'

import { useEditor, EditorContent, BubbleMenu } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Link from '@tiptap/extension-link'
import Underline from '@tiptap/extension-underline'
import { Toggle } from '@/components/ui/toggle'
import {
  Bold,
  Italic,
  Underline as UnderlineIcon,
  List,
  ListOrdered,
  Heading1,
  Heading2,
  Heading3,
  Quote,
  Link as LinkIcon,
} from 'lucide-react'
import { useCallback, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

interface RichTextEditorProps {
  value: string
  onChange: (html: string) => void
  placeholder?: string
  className?: string
  noteLayout?: boolean
  focused?: boolean
  disabled?: boolean
}

export default function RichTextEditor({
  value,
  onChange,
  placeholder = 'Write something...',
  className = '',
  noteLayout = false,
  focused = false,
  disabled = false,
}: RichTextEditorProps) {
  const [linkUrl, setLinkUrl] = useState('')

  const editor = useEditor({
    extensions: [StarterKit, Link.configure({ openOnClick: false }), Underline],
    content: value,
    immediatelyRender: false,
    onUpdate: ({ editor }) => {
      onChange((focused || noteLayout) && editor.isEmpty ? '' : editor.getHTML())
    },
    editorProps: {
      attributes: (state) => ({
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': placeholder,
        'data-placeholder': placeholder,
        'data-empty': String(
          state.doc.childCount === 1 &&
            state.doc.firstChild?.type.name === 'paragraph' &&
            state.doc.firstChild.content.size === 0
        ),
        class: focused || noteLayout
          ? `rich-content w-full bg-transparent py-4 text-base focus-visible:outline-none [&[data-empty=true]]:before:pointer-events-none [&[data-empty=true]]:before:float-left [&[data-empty=true]]:before:h-0 [&[data-empty=true]]:before:text-muted-foreground [&[data-empty=true]]:before:content-[attr(data-placeholder)] ${
              noteLayout
                ? 'min-h-[max(320px,calc(100dvh_-_17rem))] px-3 md:px-4'
                : 'min-h-[max(320px,calc(100dvh_-_19rem))] px-4 sm:text-sm'
            }`
          : 'rich-content min-h-[200px] w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
      }),
    },
  })

  const setLink = useCallback(() => {
    if (!editor) return
    const previousUrl = editor.getAttributes('link').href
    const url = linkUrl || previousUrl

    if (url === '') {
      editor.chain().focus().extendMarkRange('link').unsetLink().run()
      return
    }

    editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run()
    setLinkUrl('')
  }, [editor, linkUrl])

  if (!editor) {
    return null
  }

  return (
    <div
      data-rich-editor
      inert={disabled}
      aria-busy={disabled}
      className={`border rounded-md focus-within:ring-1 focus-within:ring-primary focus-within:border-primary transition-all duration-200 bg-card/40 ${className}`}
    >
      <div
        role="group"
        aria-label="Text formatting"
        className={
          focused || noteLayout
            ? `sticky ${noteLayout ? 'top-[calc(env(safe-area-inset-top)+4.3125rem)] md:top-0' : 'top-[calc(env(safe-area-inset-top)+8.8125rem)] md:top-[4.3125rem]'} z-10 flex flex-nowrap items-center gap-1 overflow-x-auto border-b bg-background p-2 [&>button]:h-11 [&>button]:min-w-11 [&>button]:shrink-0 [&>div]:shrink-0`
            : 'flex flex-wrap items-center gap-1 p-2 border-b bg-muted/50'
        }
        onMouseDown={(event) => {
          // Keep the editor selection without blocking the portalled link input.
          if (
            event.target instanceof Element &&
            event.currentTarget.contains(event.target) &&
            event.target.closest('button')
          ) {
            event.preventDefault()
          }
        }}
      >
        <Toggle
          size="sm"
          pressed={editor.isActive('bold')}
          onPressedChange={() => editor.chain().focus().toggleBold().run()}
          aria-label="Bold"
        >
          <Bold className="h-4 w-4" />
        </Toggle>
        <Toggle
          size="sm"
          pressed={editor.isActive('italic')}
          onPressedChange={() => editor.chain().focus().toggleItalic().run()}
          aria-label="Italic"
        >
          <Italic className="h-4 w-4" />
        </Toggle>
        <Toggle
          size="sm"
          pressed={editor.isActive('underline')}
          onPressedChange={() => editor.chain().focus().toggleUnderline().run()}
          aria-label="Underline"
        >
          <UnderlineIcon className="h-4 w-4" />
        </Toggle>
        <div className="w-px h-4 bg-border mx-1" />
        <Toggle
          size="sm"
          pressed={editor.isActive('heading', { level: 1 })}
          onPressedChange={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
          aria-label="Heading 1"
        >
          <Heading1 className="h-4 w-4" />
        </Toggle>
        <Toggle
          size="sm"
          pressed={editor.isActive('heading', { level: 2 })}
          onPressedChange={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          aria-label="Heading 2"
        >
          <Heading2 className="h-4 w-4" />
        </Toggle>
        <Toggle
          size="sm"
          pressed={editor.isActive('heading', { level: 3 })}
          onPressedChange={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
          aria-label="Heading 3"
        >
          <Heading3 className="h-4 w-4" />
        </Toggle>
        <div className="w-px h-4 bg-border mx-1" />
        <Toggle
          size="sm"
          pressed={editor.isActive('bulletList')}
          onPressedChange={() => editor.chain().focus().toggleBulletList().run()}
          aria-label="Bullet List"
        >
          <List className="h-4 w-4" />
        </Toggle>
        <Toggle
          size="sm"
          pressed={editor.isActive('orderedList')}
          onPressedChange={() => editor.chain().focus().toggleOrderedList().run()}
          aria-label="Ordered List"
        >
          <ListOrdered className="h-4 w-4" />
        </Toggle>
        <Toggle
          size="sm"
          pressed={editor.isActive('blockquote')}
          onPressedChange={() => editor.chain().focus().toggleBlockquote().run()}
          aria-label="Blockquote"
        >
          <Quote className="h-4 w-4" />
        </Toggle>
        <div className="w-px h-4 bg-border mx-1" />
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 px-2"
              aria-label="Add link"
            >
              <LinkIcon className="h-4 w-4" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-80">
            <div className="flex gap-2">
              <Input
                placeholder="https://example.com"
                className={focused ? 'text-base sm:text-sm' : undefined}
                value={linkUrl}
                onChange={(e) => setLinkUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    setLink()
                  }
                }}
              />
              <Button type="button" size="sm" onClick={setLink}>
                Add
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      </div>
      <EditorContent editor={editor} />
      {editor && (
        <BubbleMenu
          editor={editor}
          tippyOptions={{ duration: 100 }}
          className="flex items-center gap-1 bg-background border border-border shadow-md rounded-md p-1 z-50"
        >
          <Toggle
            size="sm"
            className="h-7 px-2"
            pressed={editor.isActive('bold')}
            onPressedChange={() => editor.chain().focus().toggleBold().run()}
          >
            <Bold className="h-3.5 w-3.5" />
          </Toggle>
          <Toggle
            size="sm"
            className="h-7 px-2"
            pressed={editor.isActive('italic')}
            onPressedChange={() => editor.chain().focus().toggleItalic().run()}
          >
            <Italic className="h-3.5 w-3.5" />
          </Toggle>
          <Toggle
            size="sm"
            className="h-7 px-2"
            pressed={editor.isActive('underline')}
            onPressedChange={() => editor.chain().focus().toggleUnderline().run()}
          >
            <UnderlineIcon className="h-3.5 w-3.5" />
          </Toggle>
        </BubbleMenu>
      )}
    </div>
  )
}
