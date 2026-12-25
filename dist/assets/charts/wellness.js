const C={in_focus:["sleep","body_battery","stress","steps"],at_a_glance:["resting_hr","hrv","intensity_minutes","calories"],hidden:[]},W={steps:{id:"card-wellness-steps",name:"Daily Steps",defaultSection:"in_focus"},resting_hr:{id:"card-wellness-rhr",name:"Resting Heart Rate",defaultSection:"at_a_glance"},sleep:{id:"card-wellness-sleep",name:"Sleep",defaultSection:"in_focus"},stress:{id:"card-wellness-stress",name:"Stress",defaultSection:"in_focus"},body_battery:{id:"card-wellness-body-battery",name:"Body Battery",defaultSection:"in_focus"},hrv:{id:"card-wellness-hrv",name:"HRV Status",defaultSection:"at_a_glance"},intensity_minutes:{id:"card-wellness-intensity",name:"Active Intensity Minutes",defaultSection:"at_a_glance"},calories:{id:"card-wellness-calories",name:"Daily Calories",defaultSection:"at_a_glance"},training_readiness:{id:"card-wellness-training-readiness",name:"Training Readiness",defaultSection:"readiness_vitals"},vo2max:{id:"card-wellness-vo2max",name:"VO2 Max",defaultSection:"readiness_vitals"},spo2:{id:"card-wellness-spo2",name:"Pulse Ox (SpO2)",defaultSection:"readiness_vitals"},respiration:{id:"card-wellness-respiration",name:"Respiration Rate",defaultSection:"readiness_vitals"},floors:{id:"card-wellness-floors",name:"Floors Climbed",defaultSection:"readiness_vitals"},hydration:{id:"card-wellness-hydration",name:"Hydration",defaultSection:"readiness_vitals"},weight:{id:"card-wellness-weight",name:"Weight & Body Comp",defaultSection:"readiness_vitals"}};import{openMetricTrendModal as J}from"./trends_modal.js";let g=null;function P(){return typeof window>"u"?!1:"ontouchstart"in window||typeof navigator<"u"&&navigator.maxTouchPoints>0}function p(){return P()?"":'draggable="true"'}function A(e){if(!e)return null;let s=String(e).replace("card-wellness-","").toLowerCase().trim();return s==="rhr"&&(s="resting_hr"),s==="intensity"&&(s="intensity_minutes"),W[s]?s:null}function B(){try{const e=typeof localStorage<"u"?localStorage:typeof sessionStorage<"u"?sessionStorage:null;if(!e)return JSON.parse(JSON.stringify(C));const s=e.getItem("garmin_dash_customization");if(!s)return JSON.parse(JSON.stringify(C));const i=JSON.parse(s);if(!i||typeof i!="object"||!i.wellness_layout)return JSON.parse(JSON.stringify(C));const t=i.wellness_layout;let n=(Array.isArray(t.in_focus)?t.in_focus:[]).map(A).filter(Boolean),l=(Array.isArray(t.at_a_glance)?t.at_a_glance:[]).map(A).filter(Boolean),a=(Array.isArray(t.hidden)?t.hidden:[]).map(A).filter(Boolean);const o=new Set;return n=n.filter(r=>!o.has(r)&&o.add(r)),l=l.filter(r=>!o.has(r)&&o.add(r)),a=a.filter(r=>!o.has(r)&&o.add(r)),n.length===3&&n[0]==="sleep"&&n[1]==="body_battery"&&n[2]==="steps"&&l.length===5&&l[0]==="resting_hr"&&l[1]==="stress"&&l[2]==="hrv"&&l[3]==="intensity_minutes"&&l[4]==="calories"&&a.length===0?JSON.parse(JSON.stringify(C)):{in_focus:n,at_a_glance:l,hidden:a}}catch{return JSON.parse(JSON.stringify(C))}}function F(e){try{const s=typeof localStorage<"u"?localStorage:typeof sessionStorage<"u"?sessionStorage:null;if(!s)return;let i={hidden_cards:[],thresholds:{}};try{const t=s.getItem("garmin_dash_customization");if(t){const n=JSON.parse(t);n&&typeof n=="object"&&(i=n)}}catch{}i.wellness_layout=e,s.setItem("garmin_dash_customization",JSON.stringify(i))}catch{}}function de(){F(JSON.parse(JSON.stringify(C))),g&&I(g)}function q(e,s){const i=A(e);if(!i)return;const t=B(),n=t.in_focus.includes(i),l=t.at_a_glance.includes(i);if(s==="remove")t.in_focus=t.in_focus.filter(a=>a!==i),t.at_a_glance=t.at_a_glance.filter(a=>a!==i),t.hidden.includes(i)||t.hidden.push(i);else if(s==="toggle-section")n?(t.in_focus=t.in_focus.filter(a=>a!==i),t.at_a_glance.push(i)):l&&(t.at_a_glance=t.at_a_glance.filter(a=>a!==i),t.in_focus.push(i));else{const a=n?t.in_focus:l?t.at_a_glance:null;if(a){const o=a.indexOf(i),r=s==="up"||s==="prev"?o-1:o+1;r>=0&&r<a.length&&(a.splice(o,1),a.splice(r,0,i))}}F(t),g&&I(g)}function ce(e,s="at_a_glance"){const i=A(e);if(!i)return;const t=B();t.hidden=t.hidden.filter(n=>n!==i),t.in_focus=t.in_focus.filter(n=>n!==i),t.at_a_glance=t.at_a_glance.filter(n=>n!==i),s==="in_focus"?t.in_focus.push(i):t.at_a_glance.push(i),F(t),g&&I(g)}function R(e){return e==null?"\u2014":Number(e).toLocaleString()}function _(e){if(e==null)return"\u2014";const s=Number(e)||0,i=Math.floor(s/3600),t=Math.floor(s%3600/60);return`${i}h ${t}m`}function z(e){return e==null?"\u2014":Number(e).toLocaleString()}function $(e){const s=String(e||"").toLowerCase();return s.includes("good")||s.includes("balanced")||s.includes("low")||s.includes("optimal")?"text-emerald-400 border-emerald-500/30 bg-emerald-500/10":s.includes("fair")||s.includes("medium")||s.includes("moderate")?"text-amber-400 border-amber-500/30 bg-amber-500/10":s.includes("poor")||s.includes("unbalanced")||s.includes("high")?"text-rose-400 border-rose-500/30 bg-rose-500/10":"text-cyan-400 border-cyan-500/30 bg-cyan-500/10"}function V(e,s="#10b981",i=24,t=72){if(!e||e.length===0)return"";const n=Math.max(...e,1),l=Math.max(3,Math.floor((t-(e.length-1)*3)/e.length)),a=e.map((o,c)=>{const r=Math.max(3,Math.round((o||0)/n*(i-4))),x=c*(l+3),d=i-r,u=c===e.length-1;return`<rect x="${x}" y="${d}" width="${l}" height="${r}" rx="1.5" fill="${s}" opacity="${u?"1":"0.45"}"/>`}).join("");return`<svg width="${t}" height="${i}" viewBox="0 0 ${t} ${i}" class="overflow-visible shrink-0">${a}</svg>`}function U(e,s="#f43f5e",i=24,t=72){if(!e||e.length<2)return"";const n=Math.min(...e),a=Math.max(...e,n+1)-n||1,o=t/(e.length-1),c=e.map((r,x)=>{const d=Math.round(x*o),u=Math.round(i-4-((r||n)-n)/a*(i-8));return`${d},${u}`}).join(" ");return`
    <svg width="${t}" height="${i}" viewBox="0 0 ${t} ${i}" class="overflow-visible shrink-0">
      <polyline fill="none" stroke="${s}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${c}"/>
    </svg>
  `}function Q(e,s=22,i=4,t="#10b981"){const n=Math.min(100,Math.max(0,e||0)),l=2*Math.PI*s,a=l-n/100*l,o=(s+i)*2;return`
    <svg width="${o}" height="${o}" viewBox="0 0 ${o} ${o}" class="transform -rotate-90 shrink-0">
      <circle cx="${s+i}" cy="${s+i}" r="${s}" stroke="#3b2b5e" stroke-width="${i}" fill="none"/>
      <circle cx="${s+i}" cy="${s+i}" r="${s}" stroke="${t}" stroke-width="${i}" stroke-linecap="round" fill="none" stroke-dasharray="${l}" stroke-dashoffset="${a}"/>
    </svg>
  `}function v(e,s){return`
    <div class="flex items-center space-x-1 ${P()?"opacity-80":"opacity-0 group-hover:opacity-100"} transition-opacity">
      <button type="button" data-wellness-action="prev" data-metric="${e}" title="Move earlier" class="p-1 rounded bg-[#1b132e] hover:bg-[#3b2b5e] text-zinc-400 hover:text-white text-[10px] leading-none transition">
        \u25C0
      </button>
      <button type="button" data-wellness-action="next" data-metric="${e}" title="Move later" class="p-1 rounded bg-[#1b132e] hover:bg-[#3b2b5e] text-zinc-400 hover:text-white text-[10px] leading-none transition">
        \u25B6
      </button>
      <button type="button" data-wellness-action="toggle-section" data-metric="${e}" title="${s?"Move to At a Glance":"Promote to In Focus"}" class="p-1 rounded bg-[#1b132e] hover:bg-[#3b2b5e] text-zinc-400 hover:text-white text-[10px] leading-none transition">
        ${s?"\u25BC":"\u25B2"}
      </button>
      <button type="button" data-wellness-action="remove" data-metric="${e}" title="Remove card" class="p-1 rounded bg-[#1b132e] hover:bg-rose-950/40 text-zinc-400 hover:text-rose-400 text-[10px] leading-none transition">
        \u2715
      </button>
    </div>
  `}function Y(e,s,i){const t=e.steps||0,n=e.steps_goal||1e4,l=Math.round(t/n*100),a=(s||[]).slice(-7).map(o=>o.steps||0);return i?`
      <div id="card-wellness-steps" ${p()} data-metric="steps" class="bg-[#130d21] border border-[#2d2147] rounded-xl p-5 flex flex-col justify-between group transition relative hover:border-zinc-700">
        <div class="flex items-start justify-between">
          <div>
            <div class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center space-x-1.5">
              <span class="w-2 h-2 rounded-full bg-emerald-400"></span>
              <span>Daily Steps</span>
            </div>
            <div class="text-3xl font-bold font-mono text-white mt-1.5 tabular-nums">${R(t)}</div>
            <div class="text-[11px] text-zinc-400 mt-1">Goal: ${R(n)} (${l}%)</div>
          </div>
          <div class="flex flex-col items-end space-y-2">
            ${v("steps",!0)}
            ${Q(l,24,4,"#10b981")}
          </div>
        </div>
        <div class="pt-4 mt-3 border-t border-[#2d2147] flex items-center justify-between">
          <span class="text-[11px] text-zinc-500">7-Day Daily Steps</span>
          ${V(a,"#10b981",22,90)}
        </div>
      </div>
    `:`
    <div id="card-wellness-steps" ${p()} data-metric="steps" class="bg-[#130d21] border border-[#2d2147] rounded-xl p-4 flex flex-col justify-between group transition relative hover:border-zinc-700">
      <div class="flex items-start justify-between">
        <span class="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">Steps</span>
        ${v("steps",!1)}
      </div>
      <div class="my-2">
        <div class="text-xl font-bold font-mono text-white tabular-nums">${R(t)}</div>
        <div class="text-[10px] text-zinc-400 mt-0.5">${l}% of ${R(n)}</div>
      </div>
      <div class="w-full bg-zinc-800 rounded-full h-1.5 overflow-hidden">
        <div class="bg-emerald-500 h-full rounded-full" style="width: ${Math.min(100,l)}%"></div>
      </div>
    </div>
  `}function X(e,s,i){const t=f(e.resting_hr??e.resting_heart_rate,null),n=(s||[]).slice(-7).map(d=>f(d.resting_hr??d.resting_heart_rate,null)).filter(d=>d!==null&&d>0),l=n.length>0?Math.round(n.reduce((d,u)=>d+u,0)/n.length):t,a=f(e.resting_hr_7d_avg,l),o=n,c=t!==null?`${t}`:"\u2014",r=a!==null?`${a} bpm`:"\u2014",x=t!==null?"Optimal":"No Data";return i?`
      <div id="card-wellness-rhr" ${p()} data-metric="resting_hr" class="bg-[#130d21] border border-[#2d2147] rounded-xl p-5 flex flex-col justify-between group transition relative hover:border-zinc-700">
        <div class="flex items-start justify-between">
          <div>
            <div class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center space-x-1.5">
              <span class="w-2 h-2 rounded-full bg-rose-500"></span>
              <span>Resting Heart Rate</span>
            </div>
            <div class="text-3xl font-bold font-mono text-white mt-1.5 tabular-nums">${c} <span class="text-sm font-sans font-normal text-zinc-500">bpm</span></div>
            <div class="text-[11px] text-zinc-400 mt-1">7-Day Avg: ${r}</div>
          </div>
          <div class="flex flex-col items-end space-y-2">
            ${v("resting_hr",!0)}
            <span class="px-2.5 py-0.5 rounded-full text-xs font-semibold border ${$(x)}">${x}</span>
          </div>
        </div>
        <div class="pt-4 mt-3 border-t border-[#2d2147] flex items-center justify-between">
          <span class="text-[11px] text-zinc-500">7-Day Trend</span>
          ${U(o,"#f43f5e",22,90)}
        </div>
      </div>
    `:`
    <div id="card-wellness-rhr" ${p()} data-metric="resting_hr" class="bg-[#130d21] border border-[#2d2147] rounded-xl p-4 flex flex-col justify-between group transition relative hover:border-zinc-700">
      <div class="flex items-start justify-between">
        <span class="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">Resting HR</span>
        ${v("resting_hr",!1)}
      </div>
      <div class="my-2">
        <div class="text-xl font-bold font-mono text-white tabular-nums">${c} <span class="text-xs font-normal text-zinc-500">bpm</span></div>
        <div class="text-[10px] text-zinc-400 mt-0.5">7d avg: ${r}</div>
      </div>
      <span class="inline-block self-start px-2 py-0.5 rounded text-[10px] font-semibold border ${$(x)}">${x}</span>
    </div>
  `}function Z(e,s,i){const t=f(e.sleep_seconds,null),n=f(e.sleep_score,null),l=e.sleep_quality||(n!==null?n>=80?"Good":n>=60?"Fair":"Poor":"No Data"),a=f(e.sleep_deep_seconds,null),o=f(e.sleep_light_seconds,null),c=f(e.sleep_rem_seconds,null),r=f(e.sleep_awake_seconds,null),d=a!==null||o!==null||c!==null||r!==null?Math.max(1,(a||0)+(o||0)+(c||0)+(r||0)):0,u=n!==null?`${n}/100`:"\u2014";if(i){const h=d>0?((a||0)/d*100).toFixed(1):"0",y=d>0?((o||0)/d*100).toFixed(1):"0",b=d>0?((c||0)/d*100).toFixed(1):"0",m=d>0?((r||0)/d*100).toFixed(1):"0";return`
      <div id="card-wellness-sleep" ${p()} data-metric="sleep" class="bg-[#130d21] border border-[#2d2147] rounded-xl p-5 flex flex-col justify-between group transition relative hover:border-zinc-700">
        <div class="flex items-start justify-between">
          <div>
            <div class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center space-x-1.5">
              <span class="w-2 h-2 rounded-full bg-indigo-400"></span>
              <span>Sleep</span>
            </div>
            <div class="text-3xl font-bold font-mono text-white mt-1.5 tabular-nums">${_(t)}</div>
            <div class="text-[11px] text-zinc-400 mt-1">Score: ${u} \u2022 ${l}</div>
          </div>
          <div class="flex flex-col items-end space-y-2">
            ${v("sleep",!0)}
            <span class="px-2.5 py-0.5 rounded-full text-xs font-semibold border ${$(l)}">${l}</span>
          </div>
        </div>

        <div class="pt-4 mt-3 border-t border-[#2d2147] space-y-2">
          <div class="flex items-center justify-between text-[11px] text-zinc-400">
            <span>Sleep Stages</span>
            <span class="text-zinc-500 font-mono text-[10px]">Deep ${_(a)} \u2022 REM ${_(c)}</span>
          </div>
          <div class="w-full bg-zinc-800 rounded-full h-2.5 flex overflow-hidden">
            <div style="width: ${h}%" class="bg-indigo-600 h-full" title="Deep: ${_(a)}"></div>
            <div style="width: ${y}%" class="bg-indigo-400 h-full" title="Light: ${_(o)}"></div>
            <div style="width: ${b}%" class="bg-violet-400 h-full" title="REM: ${_(c)}"></div>
            <div style="width: ${m}%" class="bg-rose-500 h-full" title="Awake: ${_(r)}"></div>
          </div>
        </div>
      </div>
    `}return`
    <div id="card-wellness-sleep" ${p()} data-metric="sleep" class="bg-[#130d21] border border-[#2d2147] rounded-xl p-4 flex flex-col justify-between group transition relative hover:border-zinc-700">
      <div class="flex items-start justify-between">
        <span class="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">Sleep</span>
        ${v("sleep",!1)}
      </div>
      <div class="my-2">
        <div class="text-xl font-bold font-mono text-white tabular-nums">${_(t)}</div>
        <div class="text-[10px] text-zinc-400 mt-0.5">Score: ${n!==null?n:"\u2014"} (${l})</div>
      </div>
      <span class="inline-block self-start px-2 py-0.5 rounded text-[10px] font-semibold border ${$(l)}">${l}</span>
    </div>
  `}function f(e,s=null){if(e==null||e===""||typeof e=="boolean")return s;const i=Number(e);return Number.isFinite(i)?i:s}function E(e){const s=Math.max(0,Math.round(f(e,0))),i=Math.floor(s/3600),t=Math.floor(s%3600/60);return i>0&&t>0?`${i}h ${t}m`:i>0?`${i}h`:`${t}m`}function K(e){return e<=25?"Rest":e<=50?"Low":e<=75?"Medium":"High"}function ee(e,s,i){const t=f(e?.stress_level,null),n=t!==null?Math.max(0,Math.min(100,Math.round(t))):null,l=e?.stress_qualifier||e?.stress_status||(n!==null?K(n):"No Data"),a=f(e?.stress_max,null),o=f(e?.stress_rest_seconds,null),c=f(e?.stress_low_seconds,null),r=f(e?.stress_medium_seconds,null),x=f(e?.stress_high_seconds,null),d=o!==null||c!==null||r!==null||x!==null;let u=0,h=0,y=0,b=0,m="\u2014",S="\u2014",M="\u2014",k="\u2014";if(d){const L=Math.max(0,o??0),N=Math.max(0,c??0),j=Math.max(0,r??0),D=Math.max(0,x??0),w=L+N+j+D;w>0&&(u=Number((L/w*100).toFixed(1)),h=Number((N/w*100).toFixed(1)),y=Number((j/w*100).toFixed(1)),b=Number(Math.max(0,100-u-h-y).toFixed(1))),m=E(L),S=E(N),M=E(j),k=E(D)}else if(n!==null){const L=Math.max(5,100-n*1.15),N=Math.max(5,65-Math.abs(n-38)*.9),j=Math.max(4,55-Math.abs(n-63)*.95),D=Math.max(2,n>50?(n-40)*.85:n*.12),w=L+N+j+D;u=Number((L/w*100).toFixed(1)),h=Number((N/w*100).toFixed(1)),y=Number((j/w*100).toFixed(1)),b=Number(Math.max(0,100-u-h-y).toFixed(1)),m=`${Math.round(u)}%`,S=`${Math.round(h)}%`,M=`${Math.round(y)}%`,k=`${Math.round(b)}%`}const T=n===null?"#71717a":n<=25?"#38bdf8":n<=50?"#fbbf24":n<=75?"#f97316":"#f43f5e",O=a!==null?` \u2022 Peak: ${Math.round(a)}`:"",H=n!==null?`${n}`:"\u2014";return i?`
      <div id="card-wellness-stress" ${p()} data-metric="stress" class="bg-[#130d21] border border-[#2d2147] rounded-xl p-5 flex flex-col justify-between group transition relative hover:border-zinc-700">
        <div class="flex items-start justify-between">
          <div>
            <div class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center space-x-1.5">
              <span class="w-2 h-2 rounded-full" style="background-color: ${T};"></span>
              <span>Stress</span>
            </div>
            <div class="text-3xl font-bold font-mono text-white mt-1.5 tabular-nums">${H} <span class="text-sm font-sans font-normal text-zinc-500">/ 100</span></div>
            <div class="text-[11px] text-zinc-400 mt-1">${l} Stress Level${O}</div>
          </div>
          <div class="flex flex-col items-end space-y-2">
            ${v("stress",!0)}
            <span class="px-2.5 py-0.5 rounded-full text-xs font-semibold border ${$(l)}">${l}</span>
          </div>
        </div>

        <div class="pt-4 mt-3 border-t border-[#2d2147] space-y-2">
          <div class="w-full bg-zinc-900 rounded-full h-2.5 overflow-hidden flex">
            <div style="width: ${u}%; background-color: #38bdf8;" title="Rest: ${m}"></div>
            <div style="width: ${h}%; background-color: #fbbf24;" title="Low: ${S}"></div>
            <div style="width: ${y}%; background-color: #f97316;" title="Med: ${M}"></div>
            <div style="width: ${b}%; background-color: #f43f5e;" title="High: ${k}"></div>
          </div>
          <div class="grid grid-cols-4 gap-1 text-[10px] text-zinc-400 font-mono">
            <div class="flex items-center space-x-1">
              <span class="w-1.5 h-1.5 rounded-full shrink-0" style="background-color: #38bdf8;"></span>
              <span class="truncate">Rest ${m}</span>
            </div>
            <div class="flex items-center space-x-1">
              <span class="w-1.5 h-1.5 rounded-full shrink-0" style="background-color: #fbbf24;"></span>
              <span class="truncate">Low ${S}</span>
            </div>
            <div class="flex items-center space-x-1">
              <span class="w-1.5 h-1.5 rounded-full shrink-0" style="background-color: #f97316;"></span>
              <span class="truncate">Med ${M}</span>
            </div>
            <div class="flex items-center space-x-1">
              <span class="w-1.5 h-1.5 rounded-full shrink-0" style="background-color: #f43f5e;"></span>
              <span class="truncate">High ${k}</span>
            </div>
          </div>
        </div>
      </div>
    `:`
    <div id="card-wellness-stress" ${p()} data-metric="stress" class="bg-[#130d21] border border-[#2d2147] rounded-xl p-4 flex flex-col justify-between group transition relative hover:border-zinc-700">
      <div class="flex items-start justify-between">
        <span class="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">Stress</span>
        ${v("stress",!1)}
      </div>
      <div class="my-2">
        <div class="text-xl font-bold font-mono text-white tabular-nums">${H} <span class="text-xs font-normal text-zinc-500">/ 100</span></div>
        <div class="text-[10px] text-zinc-400 mt-0.5">${l} Stress</div>
      </div>
      <span class="inline-block self-start px-2 py-0.5 rounded text-[10px] font-semibold border ${$(l)}">${l}</span>
    </div>
  `}function te(e,s,i){const t=e.body_battery??e.body_battery_high??null,n=typeof t=="number"&&Number.isFinite(t)?t:null,l=e.body_battery_charged??e.charged??null,a=e.body_battery_drained??e.drained??null,o=typeof l=="number"&&Number.isFinite(l)?l:null,c=typeof a=="number"&&Number.isFinite(a)?a:null,r=n!==null?n:"\u2014",x=o!==null?`+${o}`:"\u2014",d=c!==null?`-${c}`:"\u2014",u=n!==null?Math.min(100,Math.max(0,n)):0;return i?`
      <div id="card-wellness-body-battery" ${p()} data-metric="body_battery" class="bg-[#130d21] border border-[#2d2147] rounded-xl p-5 flex flex-col justify-between group transition relative hover:border-zinc-700">
        <div class="flex items-start justify-between">
          <div>
            <div class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center space-x-1.5">
              <span class="w-2 h-2 rounded-full bg-cyan-400"></span>
              <span>Body Battery</span>
            </div>
            <div class="text-3xl font-bold font-mono text-white mt-1.5 tabular-nums">${r} <span class="text-sm font-sans font-normal text-zinc-500">/ 100</span></div>
            <div class="text-[11px] text-zinc-400 mt-1">Charged: ${x} \u2022 Drained: ${d}</div>
          </div>
          <div class="flex flex-col items-end space-y-2">
            ${v("body_battery",!0)}
            <span class="px-2.5 py-0.5 rounded-full text-xs font-semibold border border-cyan-500/30 text-cyan-400 bg-cyan-500/10">${n!==null?"Active":"No Data"}</span>
          </div>
        </div>

        <div class="pt-4 mt-3 border-t border-[#2d2147] space-y-1.5">
          <div class="flex justify-between text-[11px] text-zinc-400">
            <span>Battery Level</span>
            <span class="font-mono text-[10px] text-cyan-400">${n!==null?`${n}%`:"\u2014"}</span>
          </div>
          <div class="w-full bg-zinc-800 rounded-full h-2.5 overflow-hidden">
            <div class="bg-gradient-to-r from-cyan-600 to-cyan-400 h-full rounded-full" style="width: ${u}%"></div>
          </div>
        </div>
      </div>
    `:`
    <div id="card-wellness-body-battery" ${p()} data-metric="body_battery" class="bg-[#130d21] border border-[#2d2147] rounded-xl p-4 flex flex-col justify-between group transition relative hover:border-zinc-700">
      <div class="flex items-start justify-between">
        <span class="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">Body Battery</span>
        ${v("body_battery",!1)}
      </div>
      <div class="my-2">
        <div class="text-xl font-bold font-mono text-white tabular-nums">${r} <span class="text-xs font-normal text-zinc-500">/ 100</span></div>
        <div class="text-[10px] text-zinc-400 mt-0.5">${x} / ${d}</div>
      </div>
      <div class="w-full bg-zinc-800 rounded-full h-1.5 overflow-hidden">
        <div class="bg-cyan-400 h-full rounded-full" style="width: ${u}%"></div>
      </div>
    </div>
  `}function se(e,s,i){const t=e.hrv_status??"\u2014",n=e.hrv_weekly_avg??e.hrv_7d_avg??"\u2014",l=e.hrv_last_night_avg??e.hrv_ms??"\u2014";let a=50;const o=typeof n=="number"?n:typeof l=="number"?l:null;if(o!==null&&e.hrv_baseline&&typeof e.hrv_baseline.low=="number"&&typeof e.hrv_baseline.high=="number"&&e.hrv_baseline.high>e.hrv_baseline.low){const c=e.hrv_baseline.high-e.hrv_baseline.low,r=(o-(e.hrv_baseline.low-c))/(c*3);a=Math.round(Math.max(4,Math.min(96,r*100)))}return i?`
      <div id="card-wellness-hrv" ${p()} data-metric="hrv" class="bg-[#130d21] border border-[#2d2147] rounded-xl p-5 flex flex-col justify-between group transition relative hover:border-zinc-700">
        <div class="flex items-start justify-between">
          <div>
            <div class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center space-x-1.5">
              <span class="w-2 h-2 rounded-full bg-teal-400"></span>
              <span>HRV Status</span>
            </div>
            <div class="text-3xl font-bold font-mono text-white mt-1.5 tabular-nums">${n} <span class="text-sm font-sans font-normal text-zinc-500">ms</span></div>
            <div class="text-[11px] text-zinc-400 mt-1">Last Night: ${l} ms (7d avg: ${n} ms)</div>
          </div>
          <div class="flex flex-col items-end space-y-2">
            ${v("hrv",!0)}
            <span class="px-2.5 py-0.5 rounded-full text-xs font-semibold border ${$(t)}">${t}</span>
          </div>
        </div>

        <div class="pt-4 mt-3 border-t border-[#2d2147] space-y-1.5">
          <div class="flex justify-between text-[11px] text-zinc-400">
            <span>Baseline Status</span>
            <span class="text-teal-400 text-[10px] font-semibold">${t}</span>
          </div>
          <div class="w-full bg-zinc-800 rounded-full h-2 relative overflow-hidden flex">
            <div class="w-1/3 bg-amber-500/20"></div>
            <div class="w-1/3 bg-emerald-500/40"></div>
            <div class="w-1/3 bg-amber-500/20"></div>
            <div class="absolute top-0 bottom-0 w-2 bg-teal-300 rounded-full" style="left: calc(${a}% - 4px)"></div>
          </div>
        </div>
      </div>
    `:`
    <div id="card-wellness-hrv" ${p()} data-metric="hrv" class="bg-[#130d21] border border-[#2d2147] rounded-xl p-4 flex flex-col justify-between group transition relative hover:border-zinc-700">
      <div class="flex items-start justify-between">
        <span class="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">HRV Status</span>
        ${v("hrv",!1)}
      </div>
      <div class="my-2">
        <div class="text-xl font-bold font-mono text-white tabular-nums">${n} <span class="text-xs font-normal text-zinc-500">ms</span></div>
        <div class="text-[10px] text-zinc-400 mt-0.5">Last night: ${l} ms</div>
      </div>
      <span class="inline-block self-start px-2 py-0.5 rounded text-[10px] font-semibold border ${$(t)}">${t}</span>
    </div>
  `}function ne(e,s,i){const t=f(e.intensity_minutes_weekly??e.active_intensity_minutes,null),n=f(e.intensity_minutes_goal,150),l=t!==null&&n>0?Math.round(t/n*100):0,a=e.intensity_minutes_moderate!=null||e.intensity_minutes_vigorous!=null,o=a?f(e.intensity_minutes_moderate,0):null,c=a?f(e.intensity_minutes_vigorous,0):null,r=t!==null?`${t}`:"\u2014",x=t===null?"No Data":l>=100?"Goal Met":"In Progress",d=a?`Moderate (${o}m) \u2022 Vigorous (${c}m)`:"Moderate / Vigorous: \u2014";return i?`
      <div id="card-wellness-intensity" ${p()} data-metric="intensity_minutes" class="bg-[#130d21] border border-[#2d2147] rounded-xl p-5 flex flex-col justify-between group transition relative hover:border-zinc-700">
        <div class="flex items-start justify-between">
          <div>
            <div class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center space-x-1.5">
              <span class="w-2 h-2 rounded-full bg-lime-400"></span>
              <span>Active Intensity Minutes</span>
            </div>
            <div class="text-3xl font-bold font-mono text-white mt-1.5 tabular-nums">${r} <span class="text-sm font-sans font-normal text-zinc-500">min/wk</span></div>
            <div class="text-[11px] text-zinc-400 mt-1">Goal: ${n} min (${t!==null?`${l}%`:"\u2014"})</div>
          </div>
          <div class="flex flex-col items-end space-y-2">
            ${v("intensity_minutes",!0)}
            <span class="px-2.5 py-0.5 rounded-full text-xs font-semibold border ${t!==null&&l>=100?"text-lime-400 border-lime-500/30 bg-lime-500/10":"text-zinc-400 border-zinc-700 bg-zinc-800"}">${x}</span>
          </div>
        </div>

        <div class="pt-4 mt-3 border-t border-[#2d2147] space-y-1.5">
          <div class="flex justify-between text-[11px] text-zinc-400">
            <span>${d}</span>
            <span class="text-lime-400 font-mono text-[10px]">${t!==null?`${l}%`:"\u2014"}</span>
          </div>
          <div class="w-full bg-zinc-800 rounded-full h-2.5 overflow-hidden">
            <div class="bg-lime-400 h-full rounded-full" style="width: ${Math.min(100,l)}%"></div>
          </div>
        </div>
      </div>
    `:`
    <div id="card-wellness-intensity" ${p()} data-metric="intensity_minutes" class="bg-[#130d21] border border-[#2d2147] rounded-xl p-4 flex flex-col justify-between group transition relative hover:border-zinc-700">
      <div class="flex items-start justify-between">
        <span class="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">Intensity Min</span>
        ${v("intensity_minutes",!1)}
      </div>
      <div class="my-2">
        <div class="text-xl font-bold font-mono text-white tabular-nums">${r} <span class="text-xs font-normal text-zinc-500">min</span></div>
        <div class="text-[10px] text-zinc-400 mt-0.5">${t!==null?`${l}%`:"\u2014"} of ${n}m goal</div>
      </div>
      <div class="w-full bg-zinc-800 rounded-full h-1.5 overflow-hidden">
        <div class="bg-lime-400 h-full rounded-full" style="width: ${Math.min(100,l)}%"></div>
      </div>
    </div>
  `}function ie(e,s,i){const t=f(e.daily_calories,null),n=f(e.active_calories,null),l=f(e.bmr_calories,t!==null&&n!==null?Math.max(0,t-n):null),a=t!==null&&t>0&&n!==null?Math.round(n/t*100):0;return i?`
      <div id="card-wellness-calories" ${p()} data-metric="calories" class="bg-[#130d21] border border-[#2d2147] rounded-xl p-5 flex flex-col justify-between group transition relative hover:border-zinc-700">
        <div class="flex items-start justify-between">
          <div>
            <div class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center space-x-1.5">
              <span class="w-2 h-2 rounded-full bg-orange-400"></span>
              <span>Daily Calories</span>
            </div>
            <div class="text-3xl font-bold font-mono text-white mt-1.5 tabular-nums">${z(t)} <span class="text-sm font-sans font-normal text-zinc-500">kcal</span></div>
            <div class="text-[11px] text-zinc-400 mt-1">Active: ${z(n)} \u2022 Resting: ${z(l)}</div>
          </div>
          <div class="flex flex-col items-end space-y-2">
            ${v("calories",!0)}
            <span class="px-2.5 py-0.5 rounded-full text-xs font-semibold border text-orange-400 border-orange-500/30 bg-orange-500/10">${t!==null&&n!==null?`${a}% Active`:"No Data"}</span>
          </div>
        </div>

        <div class="pt-4 mt-3 border-t border-[#2d2147] space-y-1.5">
          <div class="flex justify-between text-[11px] text-zinc-400">
            <span>Calorie Burn Split</span>
            <span class="font-mono text-[10px] text-orange-400">${n!==null?n:"\u2014"} Active / ${l!==null?l:"\u2014"} BMR</span>
          </div>
          <div class="w-full bg-zinc-800 rounded-full h-2.5 flex overflow-hidden">
            <div class="bg-orange-500 h-full" style="width: ${a}%" title="Active: ${z(n)} kcal"></div>
            <div class="bg-zinc-700 h-full flex-1" title="Resting: ${z(l)} kcal"></div>
          </div>
        </div>
      </div>
    `:`
    <div id="card-wellness-calories" ${p()} data-metric="calories" class="bg-[#130d21] border border-[#2d2147] rounded-xl p-4 flex flex-col justify-between group transition relative hover:border-zinc-700">
      <div class="flex items-start justify-between">
        <span class="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">Calories</span>
        ${v("calories",!1)}
      </div>
      <div class="my-2">
        <div class="text-xl font-bold font-mono text-white tabular-nums">${z(t)} <span class="text-xs font-normal text-zinc-500">kcal</span></div>
        <div class="text-[10px] text-zinc-400 mt-0.5">Active: ${z(n)} kcal</div>
      </div>
      <div class="w-full bg-zinc-800 rounded-full h-1.5 flex overflow-hidden">
        <div class="bg-orange-500 h-full" style="width: ${a}%"></div>
        <div class="bg-zinc-700 h-full flex-1"></div>
      </div>
    </div>
  `}function G(e,s,i,t){switch(e){case"steps":return Y(s,i,t);case"resting_hr":return X(s,i,t);case"sleep":return Z(s,i,t);case"stress":return ee(s,i,t);case"body_battery":return te(s,i,t);case"hrv":return se(s,i,t);case"intensity_minutes":return ne(s,i,t);case"calories":return ie(s,i,t);default:return""}}function I(e,s="wellness-dashboard"){if(!e)return;g=e;const i=document.getElementById(s)||document.getElementById("wellness-dashboard"),t=document.getElementById("wellness-in-focus"),n=document.getElementById("wellness-at-a-glance"),l="wellness-empty-notice";let a=document.getElementById(l);const o=e?.wellness?.current;if(!!!(o&&typeof o=="object"&&Object.keys(o).length>0)){t&&(t.innerHTML="",t.style&&(t.style.display="none")),n&&(n.innerHTML="",n.style&&(n.style.display="none"));const u=document.getElementById("wellness-readiness-vitals");u&&(u.innerHTML="",u.style&&(u.style.display="none")),i&&(a||(a=document.createElement("div"),a.id=l,a.className="border border-dashed border-[#2d2147] rounded-xl p-8 text-center flex flex-col items-center justify-center space-y-3",a.innerHTML=`
          <div class="w-10 h-10 rounded-full bg-zinc-900 border border-[#2d2147] flex items-center justify-center mb-1">
            <svg class="w-5 h-5 text-zinc-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M13 10V3L4 14h7v7l9-11h-7z"/>
            </svg>
          </div>
          <p class="text-xs font-semibold text-zinc-300">No Synced Garmin Wellness Metrics Available</p>
          <p class="text-xs text-zinc-500 max-w-md">No synced Garmin wellness metrics available. Sync with Garmin Connect to view daily wellness data.</p>
        `,i.appendChild(a)),a.classList&&typeof a.classList.remove=="function"&&a.classList.remove("hidden"),a.style&&(a.style.display="flex"));return}a&&(a.classList&&typeof a.classList.add=="function"&&a.classList.add("hidden"),a.style&&(a.style.display="none")),t&&t.style&&(t.style.display=""),n&&n.style&&(n.style.display="");const r=e?.wellness?.daily||[],x=B();t&&(x.in_focus.length===0?t.innerHTML=`
        <div class="col-span-full border border-dashed border-[#2d2147] rounded-xl p-6 text-center text-zinc-500 text-xs">
          No cards currently In Focus. Click "Edit Cards" or use the quick action buttons to promote priority metrics.
        </div>
      `:t.innerHTML=x.in_focus.map(u=>G(u,o,r,!0)).join("")),n&&(x.at_a_glance.length===0?n.innerHTML=`
        <div class="col-span-full border border-dashed border-[#2d2147] rounded-xl p-4 text-center text-zinc-500 text-xs">
          No cards in At a Glance.
        </div>
      `:n.innerHTML=x.at_a_glance.map(u=>G(u,o,r,!1)).join(""));let d=document.getElementById("wellness-readiness-vitals");!d&&i&&typeof document<"u"&&(d=document.createElement("div"),d.id="wellness-readiness-vitals",d.className="grid grid-cols-1 lg:grid-cols-12 gap-4",i.appendChild(d)),d&&(d.style&&(d.style.display=""),d.innerHTML=le(o)),ae(),oe()}function le(e){const s=f(e.training_readiness_score,null),i=e.training_readiness_level||(s===null?"No Data":s>=80?"Prime":s>=60?"High":s>=40?"Moderate":"Low"),t=s===null?"text-zinc-400":s>=80?"text-emerald-400":s>=60?"text-cyan-400":s>=40?"text-amber-400":"text-rose-400",n=s===null?"bg-zinc-600":s>=80?"bg-emerald-500":s>=60?"bg-cyan-500":s>=40?"bg-amber-500":"bg-rose-500",l=s!==null?`${s}`:"\u2014",a=s!==null?Math.max(0,Math.min(100,s)):0,o=e.vo2max_running!=null?Number(e.vo2max_running).toFixed(1):"--",c=e.vo2max_cycling!=null?Number(e.vo2max_cycling).toFixed(1):"--",r=e.spo2_avg!=null?Number(e.spo2_avg).toFixed(1):"--",x=e.spo2_low!=null?Number(e.spo2_low).toFixed(1):"--",d=e.respiration_waking!=null?Number(e.respiration_waking).toFixed(1):"--",u=e.respiration_sleep!=null?Number(e.respiration_sleep).toFixed(1):"--",h=e.floors_ascended!=null?e.floors_ascended:"--",y=e.floors_descended!=null?e.floors_descended:"--",b=e.hydration_ml!=null?Number(e.hydration_ml):null,m=f(e.hydration_goal_ml,null),S=b!=null?(b/1e3).toFixed(2):"--",M=b!=null&&m&&m>0?Math.min(100,Math.round(b/m*100)):0,k=e.weight_kg!=null?Number(e.weight_kg).toFixed(1):"--",T=e.body_fat_pct!=null?Number(e.body_fat_pct).toFixed(1):"--",O=e.bmi!=null?Number(e.bmi).toFixed(1):"--";return`
    <div id="card-wellness-training-readiness" data-metric="training_readiness" class="lg:col-span-4 bg-[#130d21] border border-[#2d2147] hover:border-cyan-500/40 rounded-xl p-5 flex flex-col justify-between transition-colors cursor-pointer">
      <div class="flex items-center justify-between">
        <span class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Training Readiness</span>
        <span class="text-[10px] font-mono px-2 py-0.5 rounded border border-[#2d2147] bg-[#1b132e] ${t}">${i}</span>
      </div>
      <div class="mt-3 flex items-baseline space-x-2">
        <span class="text-3xl font-bold font-mono tabular-nums ${t}">${l}</span>
        <span class="text-xs text-zinc-500 font-mono">/ 100</span>
      </div>
      <div class="mt-3 w-full h-2 bg-[#1b132e] rounded-full overflow-hidden">
        <div class="h-full ${n} rounded-full" style="width: ${a}%"></div>
      </div>
      <div class="mt-2 text-[11px] text-zinc-500">Click for readiness trend &amp; history</div>
    </div>

    <div class="lg:col-span-8 grid grid-cols-2 sm:grid-cols-3 gap-4">
      <div id="card-wellness-vo2max" data-metric="vo2max" class="bg-[#130d21] border border-[#2d2147] hover:border-violet-500/40 rounded-xl p-4 flex flex-col justify-between transition-colors cursor-pointer">
        <div class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">VO2 Max</div>
        <div class="mt-2 text-2xl font-bold font-mono text-violet-400 tabular-nums">${o}</div>
        <div class="mt-1 text-[11px] text-zinc-500 font-mono">Run \xB7 Cyc ${c}</div>
      </div>

      <div id="card-wellness-spo2" data-metric="spo2" class="bg-[#130d21] border border-[#2d2147] hover:border-sky-500/40 rounded-xl p-4 flex flex-col justify-between transition-colors cursor-pointer">
        <div class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Pulse Ox (SpO2)</div>
        <div class="mt-2 text-2xl font-bold font-mono text-sky-400 tabular-nums">${r}%</div>
        <div class="mt-1 text-[11px] text-zinc-500 font-mono">Low ${x}%</div>
      </div>

      <div id="card-wellness-respiration" data-metric="respiration" class="bg-[#130d21] border border-[#2d2147] hover:border-teal-500/40 rounded-xl p-4 flex flex-col justify-between transition-colors cursor-pointer">
        <div class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Respiration</div>
        <div class="mt-2 text-2xl font-bold font-mono text-teal-400 tabular-nums">${d} <span class="text-xs font-normal text-zinc-500">brpm</span></div>
        <div class="mt-1 text-[11px] text-zinc-500 font-mono">Sleep ${u} brpm</div>
      </div>

      <div id="card-wellness-floors" data-metric="floors" class="bg-[#130d21] border border-[#2d2147] hover:border-amber-500/40 rounded-xl p-4 flex flex-col justify-between transition-colors cursor-pointer">
        <div class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Floors Climbed</div>
        <div class="mt-2 text-2xl font-bold font-mono text-amber-400 tabular-nums">${h}</div>
        <div class="mt-1 text-[11px] text-zinc-500 font-mono">Descended ${y}</div>
      </div>

      <div id="card-wellness-hydration" data-metric="hydration" class="bg-[#130d21] border border-[#2d2147] hover:border-blue-500/40 rounded-xl p-4 flex flex-col justify-between transition-colors cursor-pointer">
        <div class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Hydration</div>
        <div class="mt-2 text-2xl font-bold font-mono text-blue-400 tabular-nums">${S} <span class="text-xs font-normal text-zinc-500">L</span></div>
        <div class="mt-1 text-[11px] text-zinc-500 font-mono">${m?`${M}% of ${(m/1e3).toFixed(1)}L`:"\u2014"}</div>
      </div>

      <div id="card-wellness-weight" data-metric="weight" class="bg-[#130d21] border border-[#2d2147] hover:border-fuchsia-500/40 rounded-xl p-4 flex flex-col justify-between transition-colors cursor-pointer">
        <div class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Weight &amp; Body</div>
        <div class="mt-2 text-2xl font-bold font-mono text-fuchsia-400 tabular-nums">${k} <span class="text-xs font-normal text-zinc-500">kg</span></div>
        <div class="mt-1 text-[11px] text-zinc-500 font-mono">BF ${T}% \xB7 BMI ${O}</div>
      </div>
    </div>
  `}function ae(){const e=document.getElementById("wellness-dashboard")||document.getElementById("health-fitness-dashboard")||document;!e||!e.querySelectorAll||(e.querySelectorAll("[data-wellness-action]").forEach(s=>{s.onclick=i=>{i.preventDefault(),i.stopPropagation();const t=s.getAttribute("data-wellness-action"),n=s.getAttribute("data-metric");t&&n&&q(n,t)}}),e.querySelectorAll("[data-metric]").forEach(s=>{s.hasAttribute("data-wellness-action")||(s.classList.add("cursor-pointer"),s.onclick=i=>{if(i.target&&i.target.closest&&i.target.closest("[data-wellness-action]"))return;const t=s.getAttribute("data-metric");t&&J(t,g)})}))}function oe(){if(P())return;const e=document.querySelectorAll?document.querySelectorAll('[data-metric][draggable="true"]'):[];let s=null;e.forEach(i=>{i.ondragstart=t=>{s=i.getAttribute("data-metric"),t.dataTransfer&&(t.dataTransfer.setData("text/plain",s),t.dataTransfer.effectAllowed="move"),i.classList.add("opacity-50")},i.ondragend=()=>{i.classList.remove("opacity-50"),s=null},i.ondragover=t=>{t.preventDefault(),t.dataTransfer&&(t.dataTransfer.dropEffect="move")},i.ondrop=t=>{t.preventDefault(),t.stopPropagation();const n=i.getAttribute("data-metric");if(!s||!n||s===n)return;const l=B(),a=l.in_focus.includes(s),o=l.in_focus.includes(n);if(l.in_focus=l.in_focus.filter(c=>c!==s),l.at_a_glance=l.at_a_glance.filter(c=>c!==s),o){const c=l.in_focus.indexOf(n);l.in_focus.splice(c,0,s)}else{const c=l.at_a_glance.indexOf(n);l.at_a_glance.splice(c,0,s)}F(l),g&&I(g)}})}function ue(){g=null}function fe(){const e=document.getElementById("btn-edit-home");e&&e.addEventListener("click",()=>{let s=!1;if(typeof CustomEvent=="function"&&typeof document<"u"&&typeof document.dispatchEvent=="function"){const i=new CustomEvent("garmin-dash:open-customize",{bubbles:!0,cancelable:!0});s=!document.dispatchEvent(i)}if(!s){const i=document.getElementById("customize-modal");i&&i.classList.remove("hidden")}})}export{C as DEFAULT_WELLNESS_LAYOUT,W as WELLNESS_METRIC_METADATA,ce as addWellnessCard,A as canonicalizeMetricKey,ue as clearWellnessCache,z as formatCalories,_ as formatSleepDuration,R as formatSteps,$ as getStatusBadgeColor,P as isTouchDevice,B as loadWellnessLayout,q as moveWellnessCard,J as openMetricTrendModal,I as renderWellnessDashboard,de as resetWellnessLayout,F as saveWellnessLayout,fe as setupWellnessEventListeners};
