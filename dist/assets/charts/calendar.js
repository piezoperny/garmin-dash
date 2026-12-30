import{openActivityDrawer as V}from"./activities.js";const Z=["January","February","March","April","May","June","July","August","September","October","November","December"],Q=["Mon","Tue","Wed","Thu","Fri","Sat","Sun"],le=["All","Running","Cycling","Strength","Hiking","Walking","Other"],de=[{id:"body_battery",label:"Body Battery",icon:"\u26A1"},{id:"sleep",label:"Sleep",icon:"\u{1F319}"},{id:"steps",label:"Steps",icon:"\u{1F463}"},{id:"rhr_stress",label:"RHR & Stress",icon:"\u2764\uFE0F"}],X="garmin_dash_calendar_collapsed",W="garmin_dash_customization";function ce(){try{if(typeof localStorage>"u")return!1;const e=localStorage.getItem(X);if(e==="true"||e==="1")return!0;if(e==="false"||e==="0")return!1;const t=localStorage.getItem(W);if(t){const s=JSON.parse(t);if(typeof s?.calendar_collapsed=="boolean")return s.calendar_collapsed}}catch{}return!1}function ue(e){const t=!!e;try{if(typeof localStorage>"u")return;localStorage.setItem(X,t?"true":"false");const s=localStorage.getItem(W);let r={};if(s)try{r=JSON.parse(s)||{}}catch{r={}}r.calendar_collapsed=t,localStorage.setItem(W,JSON.stringify(r))}catch{}}function F(e){const t=!!e,s=document.getElementById("calendar-inline-body");s&&s.classList.toggle("hidden",t);const r=document.getElementById("btn-toggle-inline-calendar");r&&(r.textContent=t?"Expand":"Collapse",r.setAttribute("aria-expanded",t?"false":"true"))}const n={year:null,month:null,selectedDate:null,sportFilter:"All",activeLayers:new Set(["body_battery","sleep","steps","rhr_stress"]),inlineCollapsed:ce(),modalOpen:!1,rollup:null,unit:"metric",latestDateStr:null,onOpenMetricTrend:null,initialized:!1};function D(e){const t=String(e?.type||e?.sport||e?.activity_type||"").toLowerCase();return t.includes("run")||t.includes("treadmill")||t.includes("trail")?"Running":t.includes("cycl")||t.includes("bik")||t.includes("ride")||t.includes("spin")?"Cycling":t.includes("strength")||t.includes("weight")||t.includes("gym")||t.includes("lift")?"Strength":t.includes("hik")||t.includes("mount")?"Hiking":t.includes("walk")?"Walking":"Other"}function w(e){const t=e?.date||e?.start_time||e?.timestamp||e?.calendar_date;if(!t||typeof t!="string")return null;const s=t.match(/^(\d{4}-\d{2}-\d{2})/);return s?s[1]:null}function P(e){const t=Math.max(0,Math.round(Number(e)||0));if(t===0)return"0m";const s=Math.floor(t/3600),r=Math.floor(t%3600/60);return s>0?r>0?`${s}h ${r}m`:`${s}h`:`${Math.max(1,r)}m`}function U(e,t="metric"){const s=Math.max(0,Number(e)||0);if(t==="imperial"||t==="mi"){const d=s/1609.344;return`${d.toFixed(d>=10?1:2)} mi`}const r=s/1e3;return`${r.toFixed(r>=10?1:2)} km`}function q(e){return typeof e?.distance_meters=="number"?e.distance_meters:typeof e?.distance_m=="number"?e.distance_m:typeof e?.distance_km=="number"?e.distance_km*1e3:typeof e?.distance=="number"?e.distance:0}function Y(e){return typeof e?.duration_seconds=="number"?e.duration_seconds:typeof e?.moving_time_seconds=="number"?e.moving_time_seconds:typeof e?.duration_s=="number"?e.duration_s:typeof e?.duration_sec=="number"?e.duration_sec:typeof e?.duration_min=="number"?e.duration_min*60:typeof e?.duration=="number"?e.duration:0}function pe(e){return typeof e?.elevation_gain_meters=="number"?e.elevation_gain_meters:typeof e?.elevation_gain_m=="number"?e.elevation_gain_m:typeof e?.elevation_m=="number"?e.elevation_m:0}function me(e){return typeof e?.tss=="number"?e.tss:typeof e?.training_stress_score=="number"?e.training_stress_score:0}function J(e){return String(e).padStart(2,"0")}function fe(e,t,s){return`${e}-${J(t+1)}-${J(s)}`}function be(e,t,s=[],r=[],d="All",l=null){const a=new Map;for(const x of s||[]){if(d&&d!=="All"&&D(x)!==d)continue;const f=w(x);f&&(a.has(f)||a.set(f,[]),a.get(f).push(x))}const o=new Map;for(const x of r||[]){const f=w(x);f&&o.set(f,x)}const y=new Date(Date.UTC(e,t,1)),$=new Date(Date.UTC(e,t+1,0)).getUTCDate(),v=(y.getUTCDay()+6)%7,C=Math.ceil((v+$)/7)*7,c=[];for(let x=0;x<C;x+=7){const f=[];let A=0,L=0,B=0,T=0,H=0,O=0,i=0,g=0,u=0,k=0;for(let m=0;m<7;m++){const N=x+m-v+1,E=new Date(Date.UTC(e,t,N)),z=E.getUTCFullYear(),I=E.getUTCMonth(),p=E.getUTCDate(),h=fe(z,I,p),b=I===t&&z===e,j=a.get(h)||[],S=o.get(h)||null;for(const M of j)A+=1,L+=q(M),B+=Y(M),T+=Number(M?.calories)||0,H+=pe(M),O+=me(M);S&&(typeof S.sleep_score=="number"&&(i+=S.sleep_score,g+=1),typeof S.body_battery_high=="number"&&(u+=S.body_battery_high,k+=1)),f.push({dateStr:h,dayNum:p,inMonth:b,isToday:l?h===l:!1,activities:j,wellness:S})}c.push({days:f,summary:{activityCount:A,totalDistanceMeters:L,totalDurationSec:B,totalCalories:Math.round(T),totalElevationM:Math.round(H),totalTss:Math.round(O),avgSleepScore:g>0?Math.round(i/g):null,avgBodyBatteryPeak:k>0?Math.round(u/k):null}})}return c}function ee(e){switch(e){case"Running":return"bg-emerald-500/15 text-emerald-300 border-emerald-500/30";case"Cycling":return"bg-sky-500/15 text-sky-300 border-sky-500/30";case"Strength":return"bg-amber-500/15 text-amber-300 border-amber-500/30";case"Hiking":return"bg-teal-500/15 text-teal-300 border-teal-500/30";case"Walking":return"bg-indigo-500/15 text-indigo-300 border-indigo-500/30";default:return"bg-purple-500/15 text-purple-300 border-purple-500/30"}}function te(e){switch(e){case"Running":return"\u{1F3C3}";case"Cycling":return"\u{1F6B4}";case"Strength":return"\u{1F3CB}\uFE0F";case"Hiking":return"\u{1F97E}";case"Walking":return"\u{1F6B6}";default:return"\u26A1"}}function xe(e){switch(e){case"Running":return"bg-emerald-400";case"Cycling":return"bg-sky-400";case"Strength":return"bg-amber-400";case"Hiking":return"bg-teal-400";case"Walking":return"bg-indigo-400";default:return"bg-purple-400"}}function ne(e){const t=Number(e);if(!Number.isFinite(t)||t<=0)return"--";const s=t>24?Math.round(t):Math.round(t*60),r=Math.floor(s/60),d=s%60;return`${r}h ${J(d)}m`}function se(e,t=!1){const{year:s,month:r,selectedDate:d,sportFilter:l,activeLayers:a,rollup:o,unit:y,latestDateStr:$}=n,v=o?.activities||[],C=o?.wellness?.daily||o?.wellness_daily||[],c=be(s,r,v,C,l,$),x=`${Z[r]} ${s}`,f=new Set([s-1,s,s+1]);for(const i of v){const g=w(i);g&&f.add(Number(g.slice(0,4)))}const A=Array.from(f).sort((i,g)=>g-i),L=`
    <div class="flex flex-col md:flex-row md:flex-wrap md:items-center justify-between gap-2.5 pb-3 border-b border-[#2d2147]">
      <div class="flex flex-wrap items-center justify-between md:justify-start gap-2">
        <div class="flex items-center gap-1.5">
          <button type="button" data-cal-action="prev-month" class="min-w-[36px] min-h-[36px] px-2.5 py-1.5 rounded-lg bg-[#1b132e] hover:bg-[#2d2147] text-zinc-200 border border-[#2d2147] text-xs font-semibold transition" aria-label="Previous Month">\u25C0</button>
          <div class="text-sm font-semibold text-white whitespace-nowrap px-1 text-center">${x}</div>
          <button type="button" data-cal-action="next-month" class="min-w-[36px] min-h-[36px] px-2.5 py-1.5 rounded-lg bg-[#1b132e] hover:bg-[#2d2147] text-zinc-200 border border-[#2d2147] text-xs font-semibold transition" aria-label="Next Month">\u25B6</button>
        </div>
        <div class="flex items-center gap-1.5">
          <select data-cal-action="select-year" class="min-h-[36px] bg-[#0b0714] border border-[#2d2147] rounded-lg px-2 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-purple-400">
            ${A.map(i=>`<option value="${i}" ${i===s?"selected":""}>${i}</option>`).join("")}
          </select>
          <button type="button" data-cal-action="today" class="min-h-[36px] px-2.5 py-1.5 rounded-lg bg-purple-500/15 hover:bg-purple-500/25 text-purple-300 border border-purple-500/30 text-xs font-semibold transition">Today</button>
        </div>
      </div>

      <div class="flex flex-nowrap sm:flex-wrap items-center gap-1.5 overflow-x-auto no-scrollbar max-w-full pb-0.5">
        ${le.map(i=>`
          <button
            type="button"
            data-cal-sport="${i}"
            class="shrink-0 whitespace-nowrap px-2.5 py-1.5 sm:py-1 rounded-full text-[11px] font-semibold border transition ${l===i?"bg-purple-500/25 text-white border-purple-400":"bg-[#130d21] text-zinc-400 border-[#2d2147] hover:text-zinc-200"}"
          >${i}</button>
        `).join("")}
      </div>
    </div>

    <div class="hidden md:flex flex-wrap items-center justify-between gap-2 py-2.5">
      <div class="flex flex-wrap items-center gap-1.5">
        <span class="text-[10px] font-mono uppercase tracking-wider text-zinc-500 mr-1">Wellness Layers:</span>
        ${de.map(i=>{const g=a.has(i.id);return`
            <button
              type="button"
              data-cal-layer="${i.id}"
              class="px-2.5 py-1 rounded-full text-[11px] font-medium border transition flex items-center space-x-1 ${g?"bg-emerald-500/15 text-emerald-300 border-emerald-500/35":"bg-[#130d21] text-zinc-500 border-[#2d2147] hover:text-zinc-300"}"
            >
              <span>${i.icon}</span>
              <span>${i.label}</span>
            </button>
          `}).join("")}
      </div>
    </div>
  `,B=`
    <div class="grid grid-cols-7 gap-1 text-[10px] font-mono uppercase tracking-wider text-zinc-400 pb-1">
      ${Q.map(i=>`<div class="text-center py-1">${i.slice(0,1)}<span class="hidden xs:inline">${i.slice(1)}</span></div>`).join("")}
    </div>
  `,T=c.map(i=>`<div class="grid grid-cols-7 gap-1">${i.days.map(u=>{const k=d===u.dateStr,m=k?"border-purple-400 ring-1 ring-purple-400/60 bg-[#22173a]":u.isToday?"border-emerald-500/60 bg-[#130d21]":"border-[#2d2147]/70 bg-[#0e091a]",R=u.inMonth?"":"opacity-35",N=u.activities.slice(0,3).map(z=>{const I=D(z);return`<span class="w-1.5 h-1.5 rounded-full ${xe(I)}"></span>`}).join(""),E=!!u.wellness;return`
        <button
          type="button"
          data-cal-date="${u.dateStr}"
          class="min-h-[48px] p-1 rounded-xl border flex flex-col items-center justify-between transition ${m} ${R}"
        >
          <span class="text-xs font-mono font-semibold ${u.isToday?"text-emerald-400":k?"text-white":"text-zinc-300"}">${u.dayNum}</span>
          <div class="flex items-center justify-center gap-0.5 min-h-[8px]">
            ${N||(E?'<span class="w-1 h-1 rounded-full bg-zinc-600"></span>':"")}
          </div>
        </button>
      `}).join("")}</div>`).join(""),H=`
    <div class="grid grid-cols-8 gap-1.5 text-[10px] font-mono uppercase tracking-wider text-zinc-400 pb-1.5">
      ${Q.map(i=>`<div class="text-center py-1">${i}</div>`).join("")}
      <div class="text-center py-1 text-purple-300">Week Summary</div>
    </div>
  `,O=c.map(i=>{const g=i.days.map(m=>{const N=d===m.dateStr?"border-purple-400 ring-1 ring-purple-400/50 bg-[#1b132e]":m.isToday?"border-emerald-500/50 bg-[#130d21]":"border-[#2d2147] bg-[#0e091a] hover:border-purple-500/40",E=m.inMonth?"":"opacity-45",z=m.activities.slice(0,3).map((b,j)=>{const S=D(b),M=q(b),ae=Y(b),oe=M>0?U(M,y):P(ae),ie=b.id??b.activity_id??`${m.dateStr}-${j}`;return`
          <button
            type="button"
            data-cal-act-date="${m.dateStr}"
            data-cal-act-idx="${j}"
            data-cal-act-id="${ie}"
            class="w-full text-left px-1.5 py-0.5 rounded border text-[10px] font-medium truncate flex items-center justify-between gap-1 transition hover:brightness-125 ${ee(S)}"
            title="${b.name||S}"
          >
            <span class="truncate">${te(S)} ${oe}</span>
          </button>
        `}).join(""),I=m.activities.length>3?`<div class="text-[9px] text-zinc-400 font-mono pl-1">+${m.activities.length-3} more</div>`:"",p=m.wellness,h=[];if(p){if(a.has("body_battery")&&typeof p.body_battery_high=="number"){const b=typeof p.body_battery_low=="number"?p.body_battery_low:"--";h.push(`<span class="text-[9px] font-mono text-sky-300">\u26A1${p.body_battery_high}/${b}</span>`)}if(a.has("sleep")&&(typeof p.sleep_score=="number"||typeof p.sleep_duration_min=="number")){const b=typeof p.sleep_score=="number"?`${p.sleep_score}`:ne(p.sleep_duration_min);h.push(`<span class="text-[9px] font-mono text-purple-300">\u{1F319}${b}</span>`)}if(a.has("steps")&&typeof p.steps=="number"){const b=p.steps>=1e3?`${(p.steps/1e3).toFixed(1)}k`:`${p.steps}`;h.push(`<span class="text-[9px] font-mono text-emerald-300">\u{1F463}${b}</span>`)}if(a.has("rhr_stress")&&(typeof p.resting_hr=="number"||typeof p.stress_avg=="number")){const b=typeof p.resting_hr=="number"?`${p.resting_hr}`:"--";h.push(`<span class="text-[9px] font-mono text-rose-300">\u2764\uFE0F${b}</span>`)}}return`
        <div
          data-cal-date="${m.dateStr}"
          role="button"
          tabindex="0"
          class="min-h-[88px] ${t?"sm:min-h-[108px]":""} p-1.5 rounded-lg border cursor-pointer transition flex flex-col justify-between ${N} ${E}"
        >
          <div class="flex items-center justify-between mb-1">
            <span class="text-[11px] font-mono font-semibold ${m.isToday?"text-emerald-400":"text-zinc-300"}">${m.dayNum}</span>
            ${m.isToday?'<span class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>':""}
          </div>
          <div class="space-y-1 flex-1">
            ${z}
            ${I}
          </div>
          ${h.length>0?`<div class="flex flex-wrap gap-x-1.5 gap-y-0.5 mt-1 pt-1 border-t border-[#2d2147]/60">${h.join("")}</div>`:""}
        </div>
      `}).join(""),u=i.summary,k=`
      <div class="min-h-[88px] ${t?"sm:min-h-[108px]":""} p-2 rounded-lg border border-[#2d2147] bg-[#130d21]/90 flex flex-col justify-between text-[10px]">
        <div class="font-mono font-semibold text-purple-300">${u.activityCount} ${u.activityCount===1?"workout":"workouts"}</div>
        <div class="space-y-0.5 text-zinc-300 font-mono">
          <div>${U(u.totalDistanceMeters,y)}</div>
          <div>${P(u.totalDurationSec)}</div>
          ${u.totalTss>0?`<div class="text-amber-300">${u.totalTss} TSS</div>`:`<div class="text-zinc-400">${u.totalCalories} kcal</div>`}
        </div>
        ${u.avgSleepScore!==null?`<div class="text-[9px] text-zinc-400 font-mono pt-1 border-t border-[#2d2147]/60">\u{1F319} ${u.avgSleepScore} avg</div>`:""}
      </div>
    `;return`<div class="grid grid-cols-8 gap-1.5">${g}${k}</div>`}).join("");return`
    ${L}
    <!-- Compact Mobile 7-Column Month Grid (< 768px) -->
    <div class="md:hidden space-y-1 pt-1">
      ${B}
      ${T}
    </div>
    <!-- Desktop 8-Column Month + Weekly Summary Grid (>= 768px) -->
    <div class="hidden md:block overflow-x-auto">
      <div class="min-w-[680px] space-y-1.5">
        ${H}
        ${O}
      </div>
    </div>
    <div id="${e}-day-detail" class="pt-3 border-t border-[#2d2147]">
      ${ge()}
    </div>
  `}function ge(){const{selectedDate:e,rollup:t,unit:s,sportFilter:r}=n;if(!e)return'<div class="text-xs text-zinc-500 py-2">Select a day on the calendar to inspect workouts and daily wellness.</div>';const l=(t?.activities||[]).filter(c=>!(w(c)!==e||r&&r!=="All"&&D(c)!==r)),o=(t?.wellness?.daily||t?.wellness_daily||[]).find(c=>w(c)===e)||null,y=l.length>0?l.map((c,x)=>{const f=D(c),A=U(q(c),s),L=P(Y(c)),B=c.avg_hr?`${Math.round(c.avg_hr)} bpm`:"--",T=c.calories?`${Math.round(c.calories)} kcal`:"--";return`
          <div
            data-cal-detail-act-idx="${x}"
            role="button"
            tabindex="0"
            class="p-3 rounded-xl bg-[#130d21] hover:bg-[#1b132e] border border-[#2d2147] hover:border-purple-500/40 cursor-pointer transition flex items-center justify-between gap-3"
          >
            <div class="flex items-center space-x-3 min-w-0">
              <span class="px-2 py-1 rounded-lg text-xs font-semibold border ${ee(f)}">${te(f)} ${f}</span>
              <div class="min-w-0">
                <div class="text-sm font-semibold text-white truncate">${c.title||c.name||f}</div>
                <div class="text-[11px] text-zinc-400 font-mono">${e}</div>
              </div>
            </div>
            <div class="flex items-center space-x-4 text-xs font-mono text-zinc-300 shrink-0">
              <span>${A}</span>
              <span>${L}</span>
              <span class="hidden sm:inline text-rose-300">${B}</span>
              <span class="hidden md:inline text-amber-300">${T}</span>
            </div>
          </div>
        `}).join(""):`<div class="text-xs text-zinc-500 py-2">No ${r!=="All"?r.toLowerCase()+" ":""}activities recorded on ${e}.</div>`,$=o?o.sleep_duration_min??(typeof o.sleep_seconds=="number"?Math.round(o.sleep_seconds/60):null):null,v=o?o.stress_level??o.stress_avg??"--":"--",C=o?`
    <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2">
      <div class="p-2.5 rounded-xl bg-[#130d21] border border-[#2d2147]">
        <div class="text-[10px] font-mono uppercase text-zinc-400">\u{1F319} Sleep</div>
        <div class="text-sm font-semibold text-purple-300 font-mono mt-0.5">${o.sleep_score??"--"} <span class="text-[11px] text-zinc-400">${ne($)}</span></div>
      </div>
      <div class="p-2.5 rounded-xl bg-[#130d21] border border-[#2d2147]">
        <div class="text-[10px] font-mono uppercase text-zinc-400">\u26A1 Body Battery</div>
        <div class="text-sm font-semibold text-sky-300 font-mono mt-0.5">${o.body_battery_high??"--"} / ${o.body_battery_low??"--"}</div>
      </div>
      <div class="p-2.5 rounded-xl bg-[#130d21] border border-[#2d2147]">
        <div class="text-[10px] font-mono uppercase text-zinc-400">\u{1F463} Steps</div>
        <div class="text-sm font-semibold text-emerald-300 font-mono mt-0.5">${typeof o.steps=="number"?o.steps.toLocaleString():"--"}</div>
      </div>
      <div class="p-2.5 rounded-xl bg-[#130d21] border border-[#2d2147]">
        <div class="text-[10px] font-mono uppercase text-zinc-400">\u2764\uFE0F RHR / Stress</div>
        <div class="text-sm font-semibold text-rose-300 font-mono mt-0.5">${o.resting_hr??"--"} bpm \u2022 ${v}</div>
      </div>
    </div>
  `:"";return`
    <div id="calendar-day-detail" class="space-y-2.5">
      <div class="flex items-center justify-between">
        <h3 class="text-xs font-mono uppercase tracking-wider text-purple-300">Selected Day: ${e}</h3>
        <span class="text-[11px] text-zinc-400 font-mono">${l.length} ${l.length===1?"activity":"activities"}</span>
      </div>
      <div class="space-y-2">${y}</div>
      ${C}
    </div>
  `}function re(e,t){if(!e)return;const s=e.querySelector('[data-cal-action="prev-month"]'),r=e.querySelector('[data-cal-action="next-month"]'),d=e.querySelector('[data-cal-action="select-year"]'),l=e.querySelector('[data-cal-action="today"]');s&&s.addEventListener("click",()=>{n.month===0?(n.month=11,n.year-=1):n.month-=1,_()}),r&&r.addEventListener("click",()=>{n.month===11?(n.month=0,n.year+=1):n.month+=1,_()}),d&&d.addEventListener("change",a=>{const o=Number(a.target.value);Number.isFinite(o)&&(n.year=o,_())}),l&&l.addEventListener("click",()=>{const a=n.latestDateStr||new Date().toISOString().slice(0,10),[o,y]=a.split("-").map(Number);n.year=o,n.month=y-1,n.selectedDate=a,_()}),e.querySelectorAll("[data-cal-sport]").forEach(a=>{a.addEventListener("click",()=>{n.sportFilter=a.getAttribute("data-cal-sport")||"All",_()})}),e.querySelectorAll("[data-cal-layer]").forEach(a=>{a.addEventListener("click",()=>{const o=a.getAttribute("data-cal-layer");o&&(n.activeLayers.has(o)?n.activeLayers.delete(o):n.activeLayers.add(o),_())})}),e.querySelectorAll("[data-cal-date]").forEach(a=>{a.addEventListener("click",()=>{n.selectedDate=a.getAttribute("data-cal-date"),_()})}),e.querySelectorAll("[data-cal-act-date]").forEach(a=>{a.addEventListener("click",o=>{typeof o.stopPropagation=="function"&&o.stopPropagation();const y=a.getAttribute("data-cal-act-date"),$=Number(a.getAttribute("data-cal-act-idx")),C=(n.rollup?.activities||[]).filter(c=>!(w(c)!==y||n.sportFilter!=="All"&&D(c)!==n.sportFilter))[$];C&&V(C,n.unit)})}),e.querySelectorAll("[data-cal-detail-act-idx]").forEach(a=>{a.addEventListener("click",()=>{const o=Number(a.getAttribute("data-cal-detail-act-idx")),$=(n.rollup?.activities||[]).filter(v=>!(w(v)!==n.selectedDate||n.sportFilter!=="All"&&D(v)!==n.sportFilter))[o];$&&V($,n.unit)})})}function _(){if(!n.rollup)return;const e=document.getElementById("calendar-month-badge");e&&n.year!==null&&n.month!==null&&(e.textContent=`${Z[n.month].toUpperCase()} ${n.year}`);const t=document.getElementById("calendar-inline-body"),s=typeof window<"u"&&typeof window.innerWidth=="number"&&window.innerWidth<768;t&&(!n.inlineCollapsed||s)&&(t.innerHTML=se("calendar-inline",!1),re(t,!1));const r=document.getElementById("calendar-modal-body");r&&n.modalOpen&&(r.innerHTML=se("calendar-modal",!0),re(r,!0))}function ve({onOpenMetricTrend:e}={}){if(e&&(n.onOpenMetricTrend=e),n.initialized)return;n.initialized=!0;const t=document.getElementById("btn-header-calendar");t&&t.addEventListener("click",()=>K());const s=document.getElementById("btn-open-calendar-modal");s&&s.addEventListener("click",()=>K());const r=document.getElementById("btn-toggle-inline-calendar");r&&(F(n.inlineCollapsed),r.addEventListener("click",()=>{n.inlineCollapsed=!n.inlineCollapsed,ue(n.inlineCollapsed),F(n.inlineCollapsed),n.inlineCollapsed||_()}));const d=document.getElementById("btn-close-calendar-modal");d&&d.addEventListener("click",()=>G());const l=document.getElementById("calendar-modal");l&&l.addEventListener("click",a=>{a.target===l&&G()}),document.addEventListener("click",a=>{a.target&&typeof a.target.closest=="function"&&a.target.closest('[data-open-calendar="true"]')&&K()}),document.addEventListener("keydown",a=>{a.key==="Escape"&&n.modalOpen&&G()})}function he(e,t="metric"){if(!e)return;n.rollup=e,n.unit=t;let s=null;for(const d of e.activities||[]){const l=w(d);l&&(!s||l>s)&&(s=l)}for(const d of e.wellness?.daily||e.wellness_daily||[]){const l=w(d);l&&(!s||l>s)&&(s=l)}if(n.latestDateStr=s||new Date().toISOString().slice(0,10),n.year===null||n.month===null){const[d,l]=n.latestDateStr.split("-").map(Number);n.year=d,n.month=l-1,n.selectedDate=n.latestDateStr}const r=document.getElementById("calendar-section");r&&r.classList.remove("hidden"),F(n.inlineCollapsed),_()}function K(){const e=document.getElementById("calendar-modal");e&&(n.modalOpen=!0,e.classList.remove("hidden"),e.setAttribute("aria-hidden","false"),_())}function G(){const e=document.getElementById("calendar-modal");e&&(n.modalOpen=!1,e.classList.add("hidden"),e.setAttribute("aria-hidden","true"))}function $e(){n.rollup=null,n.selectedDate=null,n.latestDateStr=null}export{le as CALENDAR_SPORT_FILTERS,de as WELLNESS_LAYERS,F as applyCalendarCollapsedState,be as buildCalendarWeeks,$e as clearCalendarCache,G as closeCalendarModal,w as extractDateStr,U as formatCalendarDistance,P as formatCalendarDuration,ve as initCalendar,ce as loadCalendarCollapsedState,D as normalizeSportCategory,K as openCalendarModal,he as renderCalendar,ue as saveCalendarCollapsedState};
