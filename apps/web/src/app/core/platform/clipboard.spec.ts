import { copyText } from './clipboard'

function viewWith(clipboard: Partial<Clipboard> | undefined): Window {
  return { navigator: { clipboard } } as unknown as Window
}

describe('copyText', () => {
  it('test_writes_the_text_and_answers_true', async () => {
    const writeText = vi.fn(async () => undefined)

    await expect(copyText(viewWith({ writeText }), 'https://app.example.com/mcp')).resolves.toBe(
      true
    )
    expect(writeText).toHaveBeenCalledWith('https://app.example.com/mcp')
  })

  it('test_a_refused_write_answers_false', async () => {
    const writeText = vi.fn(async () => {
      throw new DOMException('denied', 'NotAllowedError')
    })

    await expect(copyText(viewWith({ writeText }), 'x')).resolves.toBe(false)
  })

  it('test_no_clipboard_api_answers_false', async () => {
    await expect(copyText(viewWith(undefined), 'x')).resolves.toBe(false)
  })
})
