const tabs = document.querySelectorAll('[data-panel]')
for (const tab of tabs) {
  tab.onclick = () => {
    for (const other of tabs) {
      other.setAttribute('aria-pressed', String(other === tab))
      document.getElementById(other.dataset.panel).hidden = other !== tab
    }
  }
}
for (const block of document.querySelectorAll('pre')) {
  const copy = document.createElement('button')
  copy.textContent = 'Copy'
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(block.querySelector('code').textContent)
      copy.textContent = 'Copied'
    } catch {
      copy.textContent = 'Select text to copy'
    }
    setTimeout(() => { copy.textContent = 'Copy' }, 2000)
  }
  block.append(copy)
}
document.getElementById('http').hidden = true
