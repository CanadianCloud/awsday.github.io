import { button, field, node, paragraph, participantImage } from './dom.js'
import { download, downloadZip } from './downloads.js'

function lines(ctx, text, width, maxLines) {
  const result = []
  let line = ''
  for (const word of text.split(/\s+/)) {
    if (line && ctx.measureText(line + ' ' + word).width > width) { result.push(line); line = '' }
    line += (line ? ' ' : '') + word
  }
  if (line) result.push(line)
  return result.slice(0,maxLines).map((item,i) => i===maxLines-1 && result.length>maxLines ? item + '…' : item)
}

async function headshot(record, workspace) {
  const url = participantImage(record.profile?.photoUrl, workspace)
  if (!url) return null
  if (new URL(url, location.href).origin !== location.origin) {
    // External hosts that allow canvas use can provide an image without
    // allowing arbitrary network requests through the portal's CSP.
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.referrerPolicy = 'no-referrer'
    const timeout = setTimeout(() => image.removeAttribute('src'), 10000)
    try {
      image.src = url
      await image.decode()
      if (image.naturalWidth * image.naturalHeight > 16000000) throw new Error('Photo too large.')
      return await createImageBitmap(image)
    } finally { clearTimeout(timeout) }
  }
  const response = await fetch(url, { credentials:'same-origin', referrerPolicy:'no-referrer', signal:AbortSignal.timeout(10000) })
  if (!response.ok) throw new Error('Photo unavailable.')
  const file = await response.blob()
  if (file.size > 12000000 || !/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('Unsupported image.')
  return createImageBitmap(file)
}

async function render(record, workspace, canvas) {
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#0d3f30'
  ctx.fillRect(0,0,1200,630)
  ctx.fillStyle = '#1b5944'
  ctx.beginPath(); ctx.arc(1060,280,370,0,Math.PI*2); ctx.fill()
  ctx.fillStyle = '#ff9a28'
  ctx.fillRect(62,64,65,8)
  ctx.font = '900 30px Nunito, sans-serif'
  ctx.fillText(workspace.event.title,62,120,1060)
  const profile = record.profile
  const photo = await headshot(record,workspace).catch(()=>null)
  const width = photo ? 700 : 1040
  ctx.font = '900 62px Nunito, sans-serif'
  ctx.fillStyle = '#fff9ef'
  const title = lines(ctx,record.title,width,3)
  title.forEach((line,i) => ctx.fillText(line,62,214+74*i,width))
  ctx.font = '800 38px Nunito, sans-serif'
  const co = (record.coSpeakers || []).filter(p=>p.acceptedAt).map(p=>p.name)
  ctx.fillText([profile?.name || record.name, ...co].join(' · '),62,445,width)
  ctx.font = '600 26px Nunito, sans-serif'
  ctx.fillText([record.slot?.date || workspace.event.startDate, record.slot?.start, record.slot?.room, workspace.event.timezone].filter(Boolean).join('  /  '),62,492,width)
  ctx.fillStyle = '#ffbc62'
  ctx.fillText(workspace.city.slug + '.awsday.org',62,572,950)
  if (photo) {
    ctx.save()
    ctx.beginPath(); ctx.arc(950,308,169,0,Math.PI*2); ctx.clip()
    const size = Math.min(photo.width,photo.height)
    ctx.drawImage(photo,(photo.width-size)/2,(photo.height-size)/2,size,size,781,139,338,338)
    ctx.restore()
    photo.close()
  }
  return new Promise(resolve => canvas.toBlob(resolve,'image/png'))
}

export function mediaPanel({ workspace, records, action, notify }) {
  const approved = records.filter(r=>r.status==='approved' && !r.withdrawnAt)
  if (!approved.length) return paragraph('Approve a session to create a speaker banner.', 'helper')
  const picker = field('Session for banner','bannerTalk',{ type:'select', items:approved.map((r,i)=>[String(i),r.title]), value:'0' })
  const canvas = node('canvas', { width:1200, height:630, hidden:true, className:'banner-preview', 'aria-label':'Session banner' })
  const choose = () => approved[Number(picker.querySelector('select').value)]
  const exportMedia = async photos => {
    const files = []
    let missing = 0
    const entries = photos ? [...new Map(approved.filter(r=>r.profile?.photoUrl).map(r=>[r.email,r])).values()] : approved
    for (const item of entries) {
      try {
        const temp = document.createElement('canvas')
        temp.width=1200; temp.height=630
        let blob
        if (photos) {
          const image=await headshot(item,workspace)
          temp.width=image.width; temp.height=image.height
          temp.getContext('2d').drawImage(image,0,0)
          image.close()
          image.close()
          blob=await new Promise(resolve=>temp.toBlob(resolve,'image/jpeg',0.9))
        } else blob=await render(item,workspace,temp)
        files.push({ name:photos ? item.profile.name+'.jpg' : item.title+'.png', data:await blob.arrayBuffer() })
      } catch { missing++ }
    }
    if (!files.length) throw new Error('No downloadable files. Check the uploaded photos or remote image permissions.')
    downloadZip(workspace.city.slug + (photos ? '-headshots.zip' : '-banners.zip'),files)
    notify(files.length + ' files downloaded.' + (missing ? ' Unavailable files skipped: ' + missing : ''), !!missing)
  }
  return node('section', { className:'stack' }, node('h3',{},'Speaker media'),
    paragraph('Preview a 1200 × 630 banner before sharing. Confirm that speaker names, images and times can be made public. Remote images may block downloads.', 'helper'),
    picker, canvas,
    node('div',{className:'row'},
      button('Preview banner',{onclick:()=>action(async()=>{ await render(choose(),workspace,canvas); canvas.hidden=false })}),
      button('Download PNG',{className:'button secondary',onclick:()=>action(async()=>download('session.png',await render(choose(),workspace,canvas)))}),
      button('All banners ZIP',{className:'button quiet',onclick:()=>action(()=>exportMedia(false))}),
      button('All photos ZIP',{className:'button quiet',onclick:()=>action(()=>exportMedia(true))})))
}
