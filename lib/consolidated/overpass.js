// Building footprints are fetched server-side to avoid browser CORS restrictions.
// Successful GETs are cacheable by Vercel's CDN for repeat map visits.
const ENDPOINTS=[
 'https://overpass-api.de/api/interpreter',
 'https://overpass.kumi.systems/api/interpreter'
];
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export default async function handler(req,res){
 if(!['GET','POST'].includes(req.method))return res.status(405).json({error:'GET or POST required'});
 let body={};try{body=typeof req.body==='string'?JSON.parse(req.body||'{}'):(req.body||{})}catch{return res.status(400).json({error:'Invalid JSON request'})}
 const input=req.method==='GET'?req.query||{}:body;
 const lat=Number(input.lat),lng=Number(input.lng),radius=Math.round(Math.min(1000,Math.max(50,Number(input.radius)||350)));
 if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180)return res.status(400).json({error:'Invalid coordinates'});
 if(req.method==='GET')res.setHeader('Cache-Control','public, s-maxage=900, stale-while-revalidate=3600');
 else res.setHeader('Cache-Control','no-store');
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
   if(!r.ok)throw new Error(`HTTP ${r.status}`);
   const data=await r.json();if(!Array.isArray(data?.elements)||data.remark&&/runtime error|timed out/i.test(data.remark))throw new Error('Invalid Overpass response');
   return {data,provider:ENDPOINTS[index]};
  }catch(e){errors[index]=controllers[index].signal.aborted?'timeout':String(e?.message||e);throw e}
  finally{clearTimeout(timeout)}
 });
 try{
  const {data,provider}=await Promise.any(calls);
  controllers.forEach(c=>c.abort());
  res.setHeader('X-SunShadow-Provider',new URL(provider).hostname);
  return res.status(200).json(data);
 }catch{
  return res.status(502).json({error:'OpenStreetMap Overpass providers did not respond. Try again or select a smaller radius.',providers:errors});
 }finally{controllers.forEach(c=>c.abort())}
}
