// Copies the old Firestore data. Open the OLD Flowdesk (the Firebase one), log in, press F12, paste this in the Console, press Enter.
// It puts the text on your clipboard (version + json of each workspace you can open). Paste it into a file or send it to Claude. Reads only.
(async () => {
  const out = [];
  for (const w of (window.WORKSPACES || [])) {
    try {
      const d = await fire.doc(w.path || 'ws/' + w.id).get();
      if (d.exists) out.push({ id: w.id, version: d.data().version, json: d.data().json });
    } catch (e) { console.log('no access to', w.id); }
  }
  copy(JSON.stringify(out));
  console.log('copied', out.map(o => o.id + ' v' + o.version + ' ' + o.json.length + ' bytes'));
})();
