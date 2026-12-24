// Atorie's front page for whoever is not signed in, and at /download for everyone (fork, docs/07
// §9.1). The Worker writes the published releases into the page (landing.ts).

import { startAnimations } from './demos.js'
import { choseLocalEditor } from './local-editor-storage.js'
import { createLogo } from './logo.js'

const $ = (selector) => document.querySelector(selector)
const $$ = (selector) => [...document.querySelectorAll(selector)]

// Someone who chose the editor without an account goes on to it, at an address this page is not
// served at.
if (location.pathname !== '/download' && choseLocalEditor()) location.replace('/?local')

const icon = (id) => `<svg class="i"><use href="#${id}"/></svg>`

function element(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) node.setAttribute(key, value)
  node.append(...children)
  return node
}

function withIcon(node, id, first = false) {
  node.insertAdjacentHTML(first ? 'afterbegin' : 'beforeend', icon(id))
  return node
}

const megabytes = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`

/** @type {{version: string, date: string, size: number, file: string, mac?: {file: string, size: number}, notes: [string, string[]][]}[]} */
const releases = JSON.parse($('#releases').textContent)

function releaseArticle(release, index) {
  const { version, date, size, file, mac, notes } = release
  const build = (platform, name, bytes) =>
    withIcon(
      element(
        'a',
        { class: 'dl', href: `/downloads/desktop/${version}/${name}` },
        element('b', {}, platform),
        element('span', { class: 'num' }, megabytes(bytes))
      ),
      'down'
    )
  const list = element('dl')
  for (const [kind, items] of notes)
    list.append(
      element('dt', {}, kind),
      element('dd', {}, element('ul', {}, ...items.map((item) => element('li', {}, item))))
    )
  const details = element(
    'details',
    index === 0 ? { open: '' } : {},
    withIcon(element('summary', {}, '変更内容'), 'ch', true),
    list
  )
  return element(
    'article',
    { class: 'rel', id: `r${version}` },
    element(
      'header',
      {},
      element('h3', { class: 'num' }, version),
      element('time', { class: 'num', datetime: date }, date)
    ),
    build('Windows（64 ビット）', file, size),
    ...(mac ? [build('Mac（Apple シリコン）', mac.file, mac.size)] : []),
    details
  )
}

function releaseLink({ version, date }) {
  const link = element(
    'a',
    { class: 'num', href: `#r${version}` },
    element('b', {}, version),
    element('span', {}, date)
  )
  link.addEventListener('click', () => {
    document.getElementById(`r${version}`).querySelector('details').open = true
  })
  return element('li', {}, link)
}

$('#log').hidden = releases.length === 0
$('#rels').append(...releases.map(releaseArticle))
$('#list').append(...releases.map(releaseLink))

/** The app is for Windows and the Mac; every other device gets the browser. */
function offerDownload() {
  if (/Windows/.test(navigator.userAgent)) return
  // An iPad calls itself a Mac, but has a touch screen.
  if (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints < 2) {
    $('#get span').textContent = 'Mac 版をダウンロード'
    // The newest disk image; none is listed until a version is published with one.
    const newest = releases.find((release) => release.mac)
    $('#get').href = newest
      ? `/downloads/desktop/${newest.version}/${newest.mac.file}`
      : '/downloads/atorie-mac.app.tar.gz'
    $('#first').hidden = false
    return
  }
  $('#get').replaceChildren('ブラウザで開く')
  $('#get').href = $('#web').href
  $('#web').remove()
}
offerDownload()

// The parts of the name: the demo on show lights its own, and says what it is.
const demos = $$('.demo')
const descriptions = demos.map((demo) => {
  const text = element('div')
  text.innerHTML = demo.querySelector('.cap').innerHTML
  $('#desc').append(text)
  return text
})

// Rulers: 0 is the canvas's top left, and what is on show is marked in blue.
const stage = $('#stage')
const canvas = $('#canvas')

function drawRulers() {
  let marks = ''
  for (let y = 24; y < stage.offsetHeight; y += 10) {
    const n = y - 24
    const major = n % 100 === 0
    marks += `<path class="tk" d="M${major ? 12 : 18} ${y}.5H24"/>`
    if (major && n) marks += `<text transform="translate(10 ${y - 4}) rotate(-90)">${n}</text>`
  }
  $('#ryt').innerHTML = marks
  marks = ''
  const start = innerWidth > 860 ? 24 : 0
  for (let x = start; x < canvas.offsetWidth; x += 10) {
    const n = x - start
    const major = n % 100 === 0
    marks += `<path class="tk" d="M${x}.5 ${major ? 12 : 18}V24"/>`
    if (major && n) marks += `<text x="${x + 4}" y="10">${n}</text>`
  }
  $('#rxt').innerHTML = marks
}

const sections = $$('.stage > section').filter((part) => !part.hidden)
const reached = (part) => part.getBoundingClientRect().top < innerHeight / 2
// Versions are short: marked past the middle, one chosen in the list would give way to the next.
const releaseReached = (part) => part.getBoundingClientRect().top < Math.min(innerHeight / 3, 360)

function markShown() {
  const top = stage.getBoundingClientRect().top
  const shown = $$('.rel').findLast(releaseReached) ?? demos.findLast(reached)
  const box = (shown ?? $('#bx')).getBoundingClientRect()
  $('#span').style.transform = `translateY(${box.top - top}px)`
  $('#span').style.height = `${box.height}px`
  const logoBox = $('#bx').getBoundingClientRect()
  $('#spx').style.left = `${logoBox.left - canvas.getBoundingClientRect().left}px`
  $('#spx').style.width = `${logoBox.width}px`
  for (const link of $$('#list a'))
    link.setAttribute('aria-current', String(link.hash === `#${shown?.id}`))
  // Before the first demo its part is lit already, and after the last, its.
  const at = shown ? demos.indexOf(shown) : 0
  const lit = at < 0 ? demos.length - 1 : at
  $$('.full a').forEach((part, index) => part.setAttribute('aria-current', String(index === lit)))
  descriptions.forEach((text, index) => text.classList.toggle('on', index === lit))
  // The left shows the words of the section in the middle of the screen.
  const section = sections.findLast(reached) ?? sections[0]
  for (const part of sections) part.classList.toggle('shown', part === section)
}

const logo = createLogo({
  name: releases[0] ? `Atorie ${releases[0].version}` : 'Atorie',
  caption: releases[0]?.date,
  onChange: markShown
})
canvas.addEventListener('pointermove', (event) => {
  $('#cx').style.cssText = `opacity:1;left:${event.clientX - canvas.getBoundingClientRect().left}px`
  $('#cy').style.cssText = `opacity:1;top:${event.clientY - stage.getBoundingClientRect().top}px`
})
canvas.addEventListener('pointerleave', () => {
  $('#cx').style.opacity = '0'
  $('#cy').style.opacity = '0'
})
addEventListener('scroll', markShown, { passive: true })
new ResizeObserver(() => {
  drawRulers()
  logo.draw()
  markShown()
}).observe(stage)

startAnimations()
