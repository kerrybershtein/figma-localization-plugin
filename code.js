figma.showUI(__html__, { width: 405, height: 655 });
const STORAGE_KEY = "openai_api_key";

function collectTextNodes(nodes) {
  const out = [], seen = new Set();
  function walk(node) {
    if (!node || seen.has(node.id)) return;
    seen.add(node.id);
    if (node.type === "TEXT" && node.characters.trim()) out.push(node);
    if ("children" in node) for (const child of node.children) walk(child);
  }
  nodes.forEach(walk);
  return out;
}

function snapshot(node) {
  const len = node.characters.length, end = Math.min(1, len);
  return {
    fontName: len ? node.getRangeFontName(0,end) : node.fontName,
    fontSize: len ? node.getRangeFontSize(0,end) : node.fontSize,
    lineHeight: len ? node.getRangeLineHeight(0,end) : node.lineHeight,
    letterSpacing: len ? node.getRangeLetterSpacing(0,end) : node.letterSpacing,
    hAlign: node.textAlignHorizontal,
    vAlign: node.textAlignVertical,
    width: node.width,
    height: node.height,
    x: node.x,
    y: node.y
  };
}

function weightCandidates(style) {
  const s = String(style || "").toLowerCase();
  if (s.includes("thin")) return ["Thin","Light","Regular"];
  if (s.includes("extra light") || s.includes("extralight")) return ["ExtraLight","Light","Regular"];
  if (s.includes("light")) return ["Light","Regular"];
  if (s.includes("medium")) return ["Medium","SemiBold","Regular"];
  if (s.includes("semi bold") || s.includes("semibold") || s.includes("demi")) return ["SemiBold","Bold","Medium","Regular"];
  if (s.includes("extra bold") || s.includes("extrabold")) return ["ExtraBold","Bold","SemiBold","Regular"];
  if (s.includes("black") || s.includes("heavy")) return ["ExtraBold","Bold","SemiBold","Regular"];
  if (s.includes("bold")) return ["Bold","SemiBold","Medium","Regular"];
  return ["Regular"];
}

async function hebrewFontFor(original) {
  for (const family of ["Open Sans Hebrew","Open Sans"]) {
    for (const style of weightCandidates(original && original.style)) {
      const f={family,style};
      try { await figma.loadFontAsync(f); return f; } catch(_){}
    }
  }
  throw new Error('Open Sans Hebrew/Open Sans is not available in Figma.');
}

async function translate(apiKey, items, extra) {
  const system=[
    "Translate English product-page copy into natural polished Hebrew for an Israeli consumer website.",
    "Return ONLY a valid JSON array. Each object must contain exactly id and translation.",
    "Translate descriptive product names and headings, but preserve brand names such as Xiaomi and exact model codes.",
    "Preserve numbers, units, measurements, symbols, and technical specifications accurately.",
    "Do not invent, omit, summarize, or add information.",
    "Keep headings concise and use natural Israeli marketing phrasing rather than awkward literal translation.",
    extra ? `Additional instructions: ${extra}` : ""
  ].filter(Boolean).join("\n");

  const r=await fetch("https://api.openai.com/v1/responses",{
    method:"POST",
    headers:{"Content-Type":"application/json","Authorization":`Bearer ${apiKey}`},
    body:JSON.stringify({
      model:"gpt-5.6-luna",
      reasoning:{effort:"none"},
      input:[
        {role:"system",content:[{type:"input_text",text:system}]},
        {role:"user",content:[{type:"input_text",text:JSON.stringify(items)}]}
      ]
    })
  });
  const raw=await r.text();
  if(!r.ok){
    let d=raw; try{d=JSON.parse(raw)?.error?.message||raw}catch(_){}
    throw new Error(`OpenAI API error (${r.status}): ${d}`);
  }
  const data=JSON.parse(raw);
  let text=data.output_text||"";
  if(!text && Array.isArray(data.output)){
    for(const item of data.output) for(const part of (item.content||[]))
      if(part.type==="output_text") text+=part.text||"";
  }
  text=text.trim().replace(/^```json\s*/i,"").replace(/^```\s*/i,"").replace(/\s*```$/i,"");
  const result=JSON.parse(text);
  if(!Array.isArray(result)) throw new Error("Translation response was not a JSON array.");
  return result;
}

async function apply(nodes, result) {
  const map=new Map(result.map(x=>[String(x.id),x.translation]));
  let changed=0, flagged=0;

  for(let i=0;i<nodes.length;i++){
    const node=nodes[i], replacement=map.get(String(i));
    if(typeof replacement!=="string") continue;

    const s=snapshot(node);
    const font=await hebrewFontFor(s.fontName);
    if(s.fontName && s.fontName!==figma.mixed){
      try{await figma.loadFontAsync(s.fontName)}catch(_){}
    }

    node.characters=replacement;
    node.fontName=font;
    if(typeof s.fontSize==="number") node.fontSize=s.fontSize;
    if(s.lineHeight!==figma.mixed) node.lineHeight=s.lineHeight;
    if(s.letterSpacing!==figma.mixed) node.letterSpacing=s.letterSpacing;
    // RTL alignment mapping:
    // CENTER stays CENTER; LEFT becomes RIGHT; RIGHT stays RIGHT.
    node.textAlignHorizontal = s.hAlign === "LEFT" ? "RIGHT" : s.hAlign;
    node.textAlignVertical=s.vAlign;

    // V5 rule: NEVER change width or x/y position. Only allow height to grow.
    try {
      node.textAutoResize="HEIGHT";
      node.resize(s.width, node.height);
      node.x=s.x;
      node.y=s.y;
    } catch(_) {}

    // Flag substantial height growth for manual designer review.
    if(s.height > 0 && node.height > s.height * 1.55){
      if(!node.name.startsWith("⚠ RTL CHECK — ")) node.name="⚠ RTL CHECK — "+node.name;
      flagged++;
    }

    changed++;
  }
  return {changed,flagged};
}

figma.ui.onmessage=async(msg)=>{
  try{
    if(msg.type==="load-key"){
      figma.ui.postMessage({type:"key-loaded",hasKey:!!(await figma.clientStorage.getAsync(STORAGE_KEY))}); return;
    }
    if(msg.type==="save-key"){
      const key=String(msg.apiKey||"").trim(); if(!key) throw new Error("Paste an API key first.");
      await figma.clientStorage.setAsync(STORAGE_KEY,key);
      figma.ui.postMessage({type:"status",message:"API key saved locally."}); return;
    }
    if(msg.type==="forget-key"){
      await figma.clientStorage.deleteAsync(STORAGE_KEY);
      figma.ui.postMessage({type:"key-loaded",hasKey:false});
      figma.ui.postMessage({type:"status",message:"Saved API key removed."}); return;
    }
    if(msg.type==="translate"){
      const key=await figma.clientStorage.getAsync(STORAGE_KEY);
      if(!key) throw new Error("Save your OpenAI API key first.");
      if(!figma.currentPage.selection.length) throw new Error("Select a frame, section, group, or text layer first.");

      const nodes=collectTextNodes(figma.currentPage.selection);
      if(!nodes.length) throw new Error("No editable text layers found.");

      figma.ui.postMessage({type:"busy",value:true,message:`Found ${nodes.length} text layers…`});
      let total=0,flags=0; const BATCH=40;
      for(let start=0;start<nodes.length;start+=BATCH){
        const batch=nodes.slice(start,start+BATCH);
        const items=batch.map((n,i)=>({id:String(i),text:n.characters}));
        figma.ui.postMessage({type:"status",message:`Translating ${start+1}-${Math.min(start+BATCH,nodes.length)} of ${nodes.length}…`});
        const result=await translate(key,items,msg.instructions||"");
        const a=await apply(batch,result);
        total+=a.changed; flags+=a.flagged;
      }
      figma.notify(`Translated ${total} text layers`);
      figma.ui.postMessage({type:"done",message:`Done: ${total} translated with RTL alignment mapping. ${flags ? flags+" layer(s) marked ⚠ RTL CHECK." : "No major height changes detected."}`});
    }
  }catch(e){
    const m=e instanceof Error?e.message:String(e);
    figma.ui.postMessage({type:"error",message:m}); figma.notify(m,{error:true});
  }finally{
    if(msg.type==="translate") figma.ui.postMessage({type:"busy",value:false});
  }
};
