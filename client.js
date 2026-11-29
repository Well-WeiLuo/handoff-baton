window.__ModuleLoader__.load({
  id: 'dsh-handoff-baton',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    // 与 GoalBar / TodoPanel / QueueDock 同族的 composer 卡片样式：
    // 菜单材质 + 面板投影，浅色深色都跟随主题 token，不写死颜色。
    const STYLE_ID = 'baton-banner-style'
    const CSS = [
      '.batonbanner{box-sizing:border-box;display:flex;align-items:center;gap:10px;',
      'width:100%;min-height:36px;margin:0;padding:6px 6px 6px 12px;',
      '--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);',
      'border-radius:var(--dsw-radius-md);',
      'background:var(--dsw-specific-menu);',
      'backdrop-filter:var(--dsw-menu-backdrop-filter);',
      'box-shadow:var(--dsw-elevation-panel);',
      'color:var(--dsw-alias-label-primary);',
      'font-family:var(--dsw-font-family);}',
      '.batonbanner-label{flex:none;font-size:13px;line-height:24px;font-weight:500;',
      'color:var(--dsw-alias-label-primary);}',
      '.batonbanner-text{flex:1 1 auto;min-width:0;overflow:hidden;font-size:13px;',
      'line-height:20px;color:var(--dsw-alias-label-primary-dimmed);',
      'text-overflow:ellipsis;white-space:nowrap;}',
      '.batonbanner-close{flex:none;display:inline-flex;align-items:center;justify-content:center;',
      'width:24px;height:24px;padding:0;border:0;border-radius:999px;background:transparent;',
      'color:var(--dsw-alias-label-tertiary);cursor:pointer;font-size:16px;line-height:1;}',
      '@media (hover:hover){.batonbanner-close:hover{background:var(--dsw-alias-interactive-bg-hover);',
      'color:var(--dsw-alias-label-secondary);}}',
    ].join('')

    function ensureStyle() {
      if (typeof document === 'undefined') return
      if (document.getElementById(STYLE_ID) !== null) return
      const el = document.createElement('style')
      el.id = STYLE_ID
      el.textContent = CSS
      document.head.appendChild(el)
    }

    function apply(ctx) {
      const sessions = ctx.sessions

      function BatonBanner({ binding, sessionId }) {
        const [alert, setAlert] = React.useState(null)
        const active = binding ?? (sessionId === undefined ? undefined : sessions.binding(sessionId))

        React.useEffect(() => {
          ensureStyle()
        }, [])

        React.useEffect(() => {
          const source = active?.eventSource
          if (!source) return undefined
          let lastSeq = 0
          const stop = source.subscribe(() => {
            const snapshot = source.getSnapshot()
            const change = snapshot?.change
            if (!change || change.kind !== 'append') return
            for (const entry of change.entries) {
              const event = entry?.event
              if (!event || event.type !== 'user/message') continue
              const src = event.data?.source
              if (!src || src.kind !== 'baton-nudge') continue
              if (event.seq <= lastSeq) continue
              lastSeq = event.seq
              setAlert({
                seq: event.seq,
                text: typeof src.summary === 'string' && src.summary !== '' ? src.summary : '建议现在编写交接文档',
              })
            }
          })
          return () => stop()
        }, [active, sessionId])

        React.useEffect(() => {
          if (alert === null) return undefined
          const timer = setTimeout(() => setAlert(null), 20000)
          return () => clearTimeout(timer)
        }, [alert])

        if (alert === null) return null
        return h(
          'div',
          { className: 'batonbanner', role: 'status', 'aria-live': 'polite', 'data-baton-banner': '' },
          h('span', { className: 'batonbanner-label' }, '交接棒'),
          h('span', { className: 'batonbanner-text', title: alert.text }, alert.text),
          h(
            'button',
            {
              type: 'button',
              className: 'batonbanner-close',
              title: '关闭',
              'aria-label': '关闭交接棒提醒',
              onClick: () => setAlert(null),
            },
            '×',
          ),
        )
      }

      ctx.slots.inject('conversation.composer.dock', () =>
        ctx.slots.register(
          {
            name: 'conversation.composer.dock',
            id: 'baton-banner',
            order: 20,
            inject: (sessionId) => ({
              sessionId,
              binding: sessionId === undefined ? undefined : sessions.binding(sessionId),
            }),
          },
          BatonBanner,
        ),
      )
    }

    return {
      inject: ['slots', 'sessions'],
      apply,
    }
  },
})
