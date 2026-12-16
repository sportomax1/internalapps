const MS_BUILDINGS='https://services.arcgis.com/P3ePLMYs2RVChkJx/arcgis/rest/services/MSBFP2/FeatureServer/0/query';
function msUrl(lat,lng,radius){const d=(radius+25)/111195,dl=d/Math.max(.08,Math.cos(lat*Math.PI/180));const q={where:'1=1',geometry:[lng-dl,lat-d,lng+dl,lat+d].join(','),geometryType:'esriGeometryEnvelope',inSR:'4326',outSR:'4326',spatialRel:'esriSpatialRelIntersects',outFields:'OBJECTID',returnGeometry:'true',f:'geojson',resultRecordCount:'2000'};return MS_BUILDINGS+'?'+Object.entries(q).map(([k,v])=>encodeURIComponent(k)+'='+encodeURIComponent(v)).join('&')}
function convertMS(data){if(data.error)throw Error('Microsoft / Esri: '+(data.error.message||data.error.code));if(!Array.isArray(data.features))throw Error('Microsoft / Esri: invalid feature response');if(data.exceededTransferLimit||data.properties?.exceededTransferLimit)throw Error('Microsoft / Esri: too many buildings, reduce radius');const elements=[];for(const f of data.features){const g=f.geometry;if(!g)continue;const polys=g.type==='Polygon'?[g.coordinates]:g.type==='MultiPolygon'?g.coordinates:[];for(const [i,poly] of polys.entries()){const ring=poly[0];if(!Array.isArray(ring)||ring.length<4||!ring.every(v=>Number.isFinite(v[0])&&Number.isFinite(v[1])))continue;const id=f.id??f.properties?.OBJECTID??f.properties?.objectid??ring[0].join(',');elements.push({type:'way',id:'ms-'+id+'-'+i,tags:{building:'yes',source:'Microsoft / Esri aerial-derived footprint'},geometry:ring.map(([lon,lat])=>({lat,lon}))})}}return {elements,provider:'Microsoft / Esri'};}
// Building footprints are fetched server-side to avoid browser CORS restrictions.
// Successful GETs are cacheable by Vercel's CDN for repeat map visits.
const ENDPOINTS=[
 'https://overpass-api.de/api/interpreter',
 'https://overpass.private.coffee/api/interpreter'
];
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export default async function handler(req,res){
 if(!['GET','POST'].includes(req.method))return res.status(405).json({error:'GET or POST required'});
 let body={};try{body=typeof req.body==='string'?JSON.parse(req.body||'{}'):(req.body||{})}catch{return res.status(400).json({error:'Invalid JSON request'})}
 const input=req.method==='GET'?req.query||{}:body;

 if(input.mode==='brands'){
  const b=String(input.bbox||'').split(',').map(Number), pattern=String(input.pattern||'');
  if(b.length!==4||!b.every(Number.isFinite)||b[0]<-90||b[2]>90||b[1]<-180||b[3]>180||b[2]<=b[0]||b[3]<=b[1]||b[2]-b[0]>5||b[3]-b[1]>8||!pattern||pattern.length>500||!/^[a-zA-Z0-9 |'-]+$/.test(pattern))return res.status(400).json({error:'Invalid brand search or area too large'});
  const box=b.join(','),q='[out:json][timeout:15][bbox:'+box+'];(nwr["brand"~"'+pattern+'",i];nwr["name"~"'+pattern+'",i];);out center;';
  const endpoints=['https://overpass-api.de/api/interpreter','https://overpass.private.coffee/api/interpreter','https://overpass.osm.ch/api/interpreter'];
  // The Swiss instance is regional only; do not use it for US results.
  endpoints.pop();
  const errors=[],controllers=endpoints.map(()=>new AbortController());
  try{
   const data=await Promise.any(endpoints.map(async(endpoint,i)=>{try{
    if(i)await pause(800);
    const u=new URL(endpoint);u.searchParams.set('data',q);
    const r=await fetch(u,{headers:{Accept:'application/json','User-Agent':'InternalApps-BrandAtlas/1.1'},signal:AbortSignal.any([controllers[i].signal,AbortSignal.timeout(20000)])});
    const raw=await r.text();if(!r.ok)throw Error('HTTP '+r.status+' '+raw.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().slice(0,160));
    if(!raw.trim().startsWith('{'))throw Error('Non-JSON: '+raw.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().slice(0,160));
    const d=JSON.parse(raw);if(!Array.isArray(d.elements)||d.remark)throw Error(d.remark||'Missing elements');return d;
   }catch(e){errors.push(new URL(endpoint).hostname+': '+e.message);throw e}}));
   res.setHeader('Cache-Control','public, s-maxage=600');return res.status(200).json(data);
  }catch{return res.status(502).json({error:'Location lookup failed: '+errors.join(' | '),providers:errors})}
  finally{controllers.forEach(c=>c.abort())}
 }
 if(input.mode==='footprints'){
  const lat=Number(input.lat),lng=Number(input.lng),radius=Number(input.radius);
  if(req.method!=='GET'||input.lat==null||input.lng==null||!Number.isFinite(lat)||!Number.isFinite(lng)||!Number.isFinite(radius)||lat<18||lat>72||lng< -180||lng> -60||radius<50||radius>500)return res.status(400).json({error:'Microsoft footprints require a U.S. area and 50–500 m radius'});
  try{const r=await fetch(msUrl(lat,lng,radius),{signal:AbortSignal.timeout(18000),headers:{Accept:'application/json'}});if(!r.ok)throw Error('HTTP '+r.status);const data=convertMS(await r.json());res.setHeader('Cache-Control','public, s-maxage=900, stale-while-revalidate=3600');return res.status(200).json(data)}
  catch(e){return res.status(502).json({error:'Microsoft footprint request failed: '+String(e.message).slice(0,300)})}
 }
 if(input.mode==='imagery'){
  if(req.method!=='GET')return res.status(405).json({error:'GET required for imagery'});
  const lat=Number(input.lat),lon=Number(input.lng),size=Number(input.size),resolution=Number(input.resolution)===2048?2048:1024;
  if(!Number.isFinite(lat)||!Number.isFinite(lon)||!Number.isFinite(size)||size<.25||size>2.2||lat<24||lat>50||lon< -125||lon> -66)return res.status(400).json({error:'Invalid contiguous U.S. imagery area'});
  const d=size*1609.344/2/6371008.8*180/Math.PI,dl=d/Math.cos(lat*Math.PI/180),b=[lon-dl,lat-d,lon+dl,lat+d];
  if(b[0]< -125||b[1]<24||b[2]> -66||b[3]>50)return res.status(400).json({error:'Imagery area outside supported bounds'});
  const params={bbox:b.map(v=>v.toFixed(8)).join(','),bboxSR:'4326',imageSR:'4326',size:resolution+','+resolution,format:'jpg',adjustAspectRatio:'false',f:'image'};
  const sources=['https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer/exportImage','https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/export'];
  for(const source of sources){try{
   const u=new URL(source);u.search=new URLSearchParams(params);
   const response=await fetch(u,{signal:AbortSignal.timeout(16000),headers:{Accept:'image/jpeg,image/*'}});
   const type=response.headers.get('content-type')||'';if(!response.ok||!type.startsWith('image/'))continue;
   const bytes=Buffer.from(await response.arrayBuffer());if(bytes.length<100||bytes.length>4*1024*1024)continue;
   res.setHeader('Content-Type',type);res.setHeader('Cache-Control','public, s-maxage=86400, stale-while-revalidate=86400');res.setHeader('X-Imagery-Source','USGS-USDA');return res.status(200).send(bytes);
  }catch{}}
  return res.status(502).json({error:'USGS imagery unavailable. Basic ground remains available.'});
 }
 if(input.mode==='geocode'){
  if(req.method!=='POST')return res.status(405).json({error:'POST required for address lookup'});
  res.setHeader('Cache-Control','no-store');
  const address=typeof input.address==='string'?input.address.trim():'';
  if(address.length<5||address.length>220)return res.status(400).json({error:'Enter a full US street address'});
  const u=new URL('https://geocoding.geo.census.gov/geocoder/locations/onelineaddress');
  u.search=new URLSearchParams({address,benchmark:'Public_AR_Current',format:'json'}).toString();
  try{
   const r=await fetch(u,{headers:{Accept:'application/json'},signal:AbortSignal.timeout(18000)});
   if(!r.ok)throw Error('HTTP '+r.status);
   const data=await r.json();
   const matches=(data.result?.addressMatches||[]).slice(0,5).map(m=>({address:m.matchedAddress,lat:Number(m.coordinates?.y),lon:Number(m.coordinates?.x)})).filter(m=>Number.isFinite(m.lat)&&Number.isFinite(m.lon));
   return res.status(200).json({matches,source:'US Census Geocoder',approximate:true});
  }catch{return res.status(502).json({error:'US Census address lookup unavailable. Enter coordinates manually.'})}
 }
 const lat=Number(input.lat),lng=Number(input.lng),radius=Math.round(Math.min(1000,Math.max(50,Number(input.radius)||350)));
 if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180)return res.status(400).json({error:'Invalid coordinates'});
 res.setHeader('Cache-Control','no-store');
 let q;
 if(input.mode==='atlas'){
  const size=Number(input.size);
  if(!Number.isFinite(size)||size<.25||size>2||Math.abs(lat)>80||Math.abs(lng)>178)return res.status(400).json({error:'Atlas requires a square width of 0.25–2 miles and valid coordinates'});
  const d=size*1609.344/2/6371008.8*180/Math.PI,dl=d/Math.cos(lat*Math.PI/180);
  const b=[lat-d,lng-dl,lat+d,lng+dl].map(x=>x.toFixed(6)).join(',');
  const filters=['["building"]["building"!="no"]','["natural"="water"]','["waterway"="riverbank"]','["landuse"~"^(reservoir|grass|forest|recreation_ground|meadow|village_green)$"]','["leisure"~"^(park|garden)$"]','["natural"~"^(wood|grassland)$"]'];
  q='[out:json][timeout:22];('+filters.map(f=>'way'+f+'('+b+');relation'+f+'('+b+');').join('')+'way["highway"]('+b+'););out geom;';
 }else q='[out:json][timeout:22];way["building"](around:'+radius+','+lat+','+lng+');out geom tags;';
 const controllers=ENDPOINTS.map(()=>new AbortController());
 const errors=[];
 const calls=ENDPOINTS.map(async(endpoint,index)=>{
  // The second provider is a backup, staggered to avoid duplicate requests on fast successes.
  if(index)await pause(2500);
  if(controllers[index].signal.aborted)throw new Error('Canceled');
  const timeout=setTimeout(()=>controllers[index].abort(),24000);
  try{
   const r=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','Accept':'application/json','User-Agent':'InternalApps-SunShadow/2.0'},body:new URLSearchParams({data:q}),signal:controllers[index].signal});
   const body=await r.text();let data;
   try{data=JSON.parse(body)}catch{throw new Error('HTTP '+r.status+' non-JSON: '+body.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().slice(0,160))}
   if(!r.ok)throw new Error('HTTP '+r.status+' '+String(data.error||data.remark||data.message||'').slice(0,180));
   if(data.remark&&/error|timed?\s*out|timeout|out of memory|abort|incomplete/i.test(String(data.remark)))throw new Error(String(data.remark).slice(0,250));
   if(!Array.isArray(data?.elements))throw new Error('No OSM elements array: '+Object.keys(data||{}).slice(0,8).join(', '));
   return {data,provider:ENDPOINTS[index]};
  }catch(e){errors[index]=controllers[index].signal.aborted?'timeout':String(e?.message||e);throw e}
  finally{clearTimeout(timeout)}
 });
 try{
  const {data,provider}=await Promise.any(calls);
  controllers.forEach(c=>c.abort());
  res.setHeader('X-SunShadow-Provider',new URL(provider).hostname);
  if(req.method==='GET')res.setHeader('Cache-Control','public, s-maxage=900, stale-while-revalidate=3600');
  return res.status(200).json(data);
 }catch{
  const limited=errors.some(e=>/\b429\b|rate.limit|too many requests/i.test(e||''));
  return res.status(limited?429:502).json({error:limited?'OpenStreetMap provider rate limit. Retry later.':'OpenStreetMap providers did not return complete data.',providers:errors.map((e,i)=>new URL(ENDPOINTS[i]).hostname+': '+(e||'no response'))});
 }finally{controllers.forEach(c=>c.abort())}
}
