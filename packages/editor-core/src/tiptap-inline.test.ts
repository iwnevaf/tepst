// 初版: Claude Code / claude-opus-5-5 / 2026-11-06 (#184)
import { describe, expect, it } from 'vitest'

import { toAllowedUrl } from './tiptap-inline'

describe('toAllowedUrl', () => {
  it('http・https・mailto・tel・sms のスキームを、大文字小文字を区別せずに受け付ける', () => {
    const accepted = [
      'http://a.example/',
      'https://a.example/path?q=1#x',
      'HTTPS://A.EXAMPLE/',
      'HtTp://a.example/',
      'mailto:a@example.com',
      'MAILTO:a@example.com',
      'tel:+81-3-0000-0000',
      'sms:+81-90-0000-0000',
    ]
    for (const url of accepted) {
      expect(toAllowedUrl(url), url).toBe(url)
    }
  })

  it('前後の空白・制御文字と、途中のタブ・改行を除いてから判定し、除いた URL を返す', () => {
    expect(toAllowedUrl('  https://a.example/ ')).toBe('https://a.example/')
    expect(toAllowedUrl('\u0000\u001F https://a.example/\n')).toBe('https://a.example/')
    expect(toAllowedUrl('ht\ttps://a.example/')).toBe('https://a.example/')
    expect(toAllowedUrl('https://a.\r\nexample/')).toBe('https://a.example/')
  })

  it('危険なスキームは、大文字小文字や途中の空白・タブ・改行で変形しても受け付けない', () => {
    const rejected = [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'JaVa\tScript:alert(1)',
      'java\nscript:alert(1)',
      'java\rscript:alert(1)',
      '  javascript:alert(1)',
      '\u0001javascript:alert(1)',
      'vbscript:msgbox(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'blob:https://a.example/0000',
    ]
    for (const url of rejected) {
      expect(toAllowedUrl(url), JSON.stringify(url)).toBeUndefined()
    }
  })

  it('相対パス・スキームの無い値・# で始まる値・空の値は受け付けない', () => {
    const rejected = ['/wiki/Foo', './a.html', '//a.example/', 'www.example.com', '#top', '', '   ', 'https', ':https']
    for (const url of rejected) {
      expect(toAllowedUrl(url), JSON.stringify(url)).toBeUndefined()
    }
  })
})
