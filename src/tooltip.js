// 每份文档共享一个提示层。服务端导入不触碰 DOM。
let api
export function ensureTips() {
  if (typeof document === 'undefined' || api) return
  api = document[Symbol.for('yi-ui.tips')] ??= install()
}
export const show = (trigger) => {
  ensureTips()
  api.show(trigger)
}
export const dismiss = () => api?.dismiss()
export const cancelTimer = () => api?.cancelTimer()

export function install(scope = '') {
  const cleanup = []
  function listen(target, type, handler, opts) {
    target.addEventListener(type, handler, opts)
    cleanup.push(() => target.removeEventListener(type, handler, opts))
  }
  const operations =
    'button, a[href], summary, [role="button"], [role^="menuitem"], [role="option"], [role="tab"], [data-tip]'
  const tooltip = document.createElement('div')
  tooltip.id = scope ? 'dsk-icon-tooltip' : 'yi-icon-tooltip'
  tooltip.className = 'icon-tooltip'
  tooltip.setAttribute('role', 'tooltip')
  tooltip.setAttribute('popover', 'manual')

  const portal = document.createElement('div')
  portal.className = 'dsk-root dsk-portal'
  let visibleFor
  let pendingFor
  let timer

  function operation(target) {
    const trigger = target instanceof Element ? target.closest(operations) : null
    if (scope && !trigger?.closest(scope)) return null
    if (trigger?.matches('summary, [data-tip]') || trigger?.querySelector('svg')) return trigger
    return null
  }

  function visibleLabel(trigger) {
    const label = trigger.cloneNode(true)
    label.querySelectorAll('svg, kbd, [aria-hidden="true"], [hidden]').forEach((item) => item.remove())
    return label.textContent.replace(/\s+/g, ' ').trim()
  }

  function accessibleLabel(trigger) {
    const ids = trigger.getAttribute('aria-labelledby')
    const referenced = ids
      ?.trim()
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent.trim())
      .filter(Boolean)
      .join(' ')
    return referenced || trigger.getAttribute('aria-label') || visibleLabel(trigger)
  }

  function message(trigger, label) {
    const explicit = trigger.getAttribute('data-tip')?.trim()
    if (trigger.matches('[aria-disabled="true"], :disabled'))
      return (explicit || label) + ' · ' + (trigger.dataset.disabledReason || '当前不可用')
    if (explicit) return explicit
    if (trigger.getAttribute('data-slot') === 'select-trigger') return '选择' + label
    if (trigger.matches('[data-slot="accordion-trigger"], [data-slot="collapsible-trigger"]'))
      return (trigger.getAttribute('aria-expanded') === 'true' ? '收起：' : '展开：') + label
    if (trigger.matches('summary')) return `${trigger.parentElement.open ? '收起' : '展开'}：${label}`
    return label
  }

  function position() {
    const { top, bottom, left, width } = visibleFor.getBoundingClientRect()
    const viewportWidth = document.documentElement.clientWidth
    const viewportHeight = document.documentElement.clientHeight
    if (
      !visibleFor.checkVisibility() ||
      bottom <= 0 ||
      top >= viewportHeight ||
      left + width <= 0 ||
      left >= viewportWidth
    ) {
      dismiss()
      return
    }
    const { width: bubbleWidth, height: bubbleHeight } = tooltip.getBoundingClientRect()
    const margin = 8
    const gap = 4
    const fitsAbove = top >= bubbleHeight + gap + margin
    // 资料筛选栏紧贴主工具栏，优先向下显示，留出上方的添加入口。
    const preferBelow =
      bottom + gap + bubbleHeight + margin <= viewportHeight && visibleFor.closest('[data-tip-side="bottom"]')
    let x = left + (width - bubbleWidth) / 2
    let y = fitsAbove && !preferBelow ? top - bubbleHeight - gap : bottom + gap
    const menu = visibleFor.closest('[role="menu"], [role="listbox"]')?.getBoundingClientRect()
    if (menu) {
      // 有空间时靠近菜单侧边显示，避免遮住相邻选项。
      if (menu.right + gap + bubbleWidth + margin <= viewportWidth) {
        x = menu.right + gap
        y = (top + bottom - bubbleHeight) / 2
      } else if (menu.left >= bubbleWidth + gap + margin) {
        x = menu.left - gap - bubbleWidth
        y = (top + bottom - bubbleHeight) / 2
      }
    }
    tooltip.style.left = `${Math.max(margin, Math.min(x, viewportWidth - bubbleWidth - margin))}px`
    tooltip.style.top = `${Math.max(margin, Math.min(y, viewportHeight - bubbleHeight - margin))}px`
  }

  function cancelTimer() {
    clearTimeout(timer)
    pendingFor = undefined
  }

  function setDescription(trigger, add) {
    const current = trigger.getAttribute('aria-describedby')
    const ids = (current || '').split(/\s+/).filter((id) => id && id !== tooltip.id)
    if (add) ids.push(tooltip.id)
    const next = ids.join(' ')
    if (next) trigger.setAttribute('aria-describedby', next)
    else if (current !== null) trigger.removeAttribute('aria-describedby')
  }

  function dismiss() {
    cancelTimer()
    if (!visibleFor) return
    changes.disconnect()
    setDescription(visibleFor, false)
    tooltip.hidePopover()
    tooltip.remove()
    portal.remove()
    visibleFor = undefined
  }

  function refresh() {
    if (!visibleFor) return
    const label = accessibleLabel(visibleFor)
    const text = message(visibleFor, label)
    if (!text) {
      dismiss()
      return
    }
    tooltip.textContent = text
    setDescription(visibleFor, text !== label)
    position()
  }

  const changes = new MutationObserver(refresh)

  function show(trigger) {
    dismiss()
    if (!trigger.isConnected || !trigger.checkVisibility()) return
    // 留在当前模态范围内，使用户也能将指针移入气泡阅读。
    const modal = trigger.closest(
      'dialog:modal, [role="dialog"], [role="alertdialog"], [data-slot="dropdown-menu-content"], [data-slot="select-content"]',
    )
    const owner = modal || (scope && trigger.closest('.dsk-root'))
    if (scope && !owner) document.body.append(portal)
    ;(owner || (scope ? portal : document.body)).append(tooltip)
    tooltip.showPopover()
    visibleFor = trigger
    refresh()
    if (visibleFor)
      changes.observe(trigger, {
        subtree: true,
        childList: true,
        characterData: true,
        attributeFilter: [
          'data-tip',
          'aria-label',
          'aria-labelledby',
          'aria-expanded',
          'aria-disabled',
          'data-disabled-reason',
          'disabled',
        ],
      })
  }

  listen(document, 'pointerover', (event) => {
    if (event.pointerType === 'touch') return
    if (tooltip.contains(event.target)) {
      cancelTimer()
      return
    }
    const trigger = operation(event.target)
    if (!trigger || trigger === pendingFor) return
    if (trigger === visibleFor) {
      cancelTimer()
      return
    }
    dismiss()
    pendingFor = trigger
    timer = setTimeout(() => show(trigger), 160)
  })

  listen(document, 'pointerout', (event) => {
    if (event.pointerType === 'touch') return
    const trigger = tooltip.contains(event.target) ? visibleFor : operation(event.target)
    if (!trigger || trigger.contains(event.relatedTarget) || tooltip.contains(event.relatedTarget)) return
    if (trigger === pendingFor) cancelTimer()
    if (trigger !== visibleFor || trigger.matches(':focus-visible')) return
    // Focus may have left first. Keep just one dismissal so returning with
    // the pointer cancels both reasons to hide this tip.
    clearTimeout(timer)
    timer = setTimeout(dismiss, 220)
  })

  listen(document, 'focusin', (event) => {
    const trigger = operation(event.target)
    if (!trigger?.matches(':focus-visible')) return
    // 菜单关闭时浏览器同步恢复焦点，等本轮 Popover 操作结束后再打开气泡。
    dismiss()
    pendingFor = trigger
    timer = setTimeout(() => {
      if (trigger.matches(':focus-visible')) show(trigger)
      else cancelTimer()
    }, 0)
  })
  listen(document, 'focusout', (event) => {
    if (event.target === pendingFor) cancelTimer()
    if (event.target !== visibleFor) return
    // Menus can hand focus back to the list when the pointer enters a tip.
    // Give pointerover time to cancel this dismissal.
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (!tooltip.matches(':hover')) dismiss()
    }, 220)
  })
  listen(document, 'pointerdown', dismiss, true)
  listen(
    document,
    'click',
    (event) => {
      dismiss()
      const trigger = operation(event.target)
      if (trigger?.hasAttribute('data-help')) show(trigger)
    },
    true,
  )
  listen(
    window,
    'keydown',
    (event) => {
      if (event.key !== 'Escape') return
      if (event.isComposing || event.keyCode === 229) {
        if (scope && event.target instanceof Element && event.target.closest(scope))
          event.stopImmediatePropagation()
        return
      }
      // Let the owning dialog/menu handle the same Escape. A standalone tip
      // consumes it, so the host cannot accidentally leave the active view.
      const surface =
        visibleFor?.closest(
          '[role=dialog],[role=alertdialog],[role=menu],[role=listbox],.k-reader,.k-full',
        ) ||
        (scope &&
          document.querySelector('.dsk-root [role=dialog],.dsk-root [role=menu],.dsk-root [role=listbox]'))
      if (visibleFor && !surface) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
      dismiss()
    },
    true,
  )
  listen(
    document,
    'toggle',
    (event) => {
      if (!visibleFor || !event.target.contains(visibleFor)) return
      if (event.target.matches('details')) refresh()
      else if (event.newState === 'closed') dismiss()
    },
    true,
  )
  listen(window, 'resize', () => {
    if (visibleFor) position()
  })
  listen(
    document,
    'scroll',
    () => {
      if (visibleFor) position()
    },
    { capture: true, passive: true },
  )

  return {
    show,
    dismiss,
    cancelTimer,
    dispose() {
      dismiss()
      cleanup.forEach((fn) => fn())
    },
  }
}
