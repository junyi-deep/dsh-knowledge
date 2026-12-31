import { useEffect, useState, type ReactNode, type ComponentProps } from 'react'
import { Check, X } from 'lucide-react'
import { Button } from './components/ui/button'
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogClose } from './components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from './components/ui/dropdown-menu'

export { Input } from './components/ui/input'
export { Textarea } from './components/ui/textarea'
export function Btn({
  tip,
  children,
  disabled,
  disabledReason,
  className = '',
  ...props
}: ComponentProps<typeof Button> & { tip: string; disabledReason?: string }) {
  return (
    <Button
      type="button"
      variant="ghost"
      className={'btn ' + className}
      data-tip={tip}
      data-disabled-reason={disabled ? disabledReason : undefined}
      aria-label={tip}
      {...props}
      {...(disabled
        ? {
            'aria-disabled': true,
            onClick: (event: React.MouseEvent) => {
              event.preventDefault()
              event.stopPropagation()
            },
          }
        : {})}
    >
      {children}
    </Button>
  )
}
type Item = { label: string; action: () => void; icon?: ReactNode; selected?: boolean }
export function Menu({
  tip,
  children,
  items,
  className = '',
  align = 'start',
}: {
  tip: string
  children: ReactNode
  items: Item[]
  className?: string
  align?: 'start' | 'end'
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Btn tip={tip} className={className} />}>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align={align} sideOffset={6} className="menu">
        {items.map((i) => (
          <DropdownMenuItem
            className="option"
            key={i.label}
            data-tip={i.label}
            aria-label={i.label}
            onClick={i.action}
          >
            {i.icon}
            {i.label}
            {i.selected && <Check size={15} className="ml-auto" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
export function Modal({
  title,
  description,
  close,
  children,
  className = '',
}: {
  title: string
  description?: string
  close: () => void
  children: ReactNode
  className?: string
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent showCloseButton={false} className={'modal ' + className}>
        <div className="flex items-center justify-between gap-3">
          <DialogTitle className="dialogtitle">{title}</DialogTitle>
          <DialogClose render={<Btn tip="关闭窗口" className="icon" />}>
            <X />
          </DialogClose>
        </div>
        <DialogDescription className={description ? 'description' : 'sr-only'}>
          {description || title}
        </DialogDescription>
        {children}
      </DialogContent>
    </Dialog>
  )
}
export function useNarrow(width: number) {
  const q = '(max-width: ' + width + 'px)'
  const [narrow, set] = useState(() => matchMedia(q).matches)
  useEffect(() => {
    const media = matchMedia(q)
    const handle = () => set(media.matches)
    media.addEventListener('change', handle)
    return () => media.removeEventListener('change', handle)
  }, [q])
  return narrow
}
