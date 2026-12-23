// Temporary, synthetic PostgreSQL only. No application configuration is read.
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const net=require('node:net');
const bin='C:/Program Files/PostgreSQL/15/bin';
const data=fs.mkdtempSync(path.join(__dirname,'.bbc16-pg-'));
const out=path.join(process.env.BOTLOG_QUERY_RESULTS_DIR || __dirname,'bbc16-plans.txt');
const run=(name,args)=>execFileSync(path.join(bin,name+'.exe'),args,{encoding:'utf8',windowsHide:true,timeout:30000,stdio:name==='psql'?'pipe':'ignore'});
async function main(){
  const server=net.createServer();await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const port=server.address().port;await new Promise(r=>server.close(r));
  let started=false;
  try{
    run('initdb',['-D',data,'-U','bbc16_fixture','--auth=trust','--no-locale','-E','UTF8']);
    started=true; // Attempt shutdown even if pg_ctl startup throws after spawning postgres.
    run('pg_ctl',['-D',data,'-l',path.join(data,'server.log'),'-o',`-h 127.0.0.1 -p ${port} -F`,'-w','start']);
    const sql=`SET statement_timeout='5s';
CREATE TABLE "RobLog" (id serial primary key, "robberId" text, "victimId" text, timestamp timestamptz, success boolean, amount int, reason text);
CREATE INDEX "RobLog_robberId_victimId_idx" ON "RobLog" ("robberId","victimId");
CREATE TABLE "HoldupLog" (id serial primary key,"victimId" text,"leaderId" text,participants jsonb,timestamp timestamptz,success boolean,"totalLoot" int);
INSERT INTO "RobLog" ("robberId","victimId",timestamp,success,amount,reason) SELECT 'u'||(g%1200),'u'||((g*7)%1200),'2026-01-01'::timestamptz+g*interval '1 second',g%3<>0,10,'synthetic' FROM generate_series(1,24000) g;
INSERT INTO "HoldupLog" ("victimId","leaderId",participants,timestamp,success,"totalLoot") SELECT 'u'||(g%1200),'u'||((g*7)%1200),jsonb_build_array('u'||((g*7)%1200),'u'||((g*7+1)%1200),'u'||((g*7+2)%1200)),'2026-01-01'::timestamptz+g*interval '1 second',g%3<>0,10 FROM generate_series(1,24000) g;
ANALYZE;
\\echo BASELINE: 24000 rows per log, 1200 distinct synthetic users, 3 participants per holdup
EXPLAIN (ANALYZE,BUFFERS) SELECT * FROM "RobLog" WHERE "victimId"='u7' AND success=true ORDER BY timestamp DESC LIMIT 1;
EXPLAIN (ANALYZE,BUFFERS) SELECT * FROM "RobLog" WHERE "robberId"='u1' AND success=true ORDER BY timestamp DESC LIMIT 1;
EXPLAIN (ANALYZE,BUFFERS) SELECT * FROM "HoldupLog" WHERE "victimId"='u1' AND success=true ORDER BY timestamp DESC LIMIT 1;
EXPLAIN (ANALYZE,BUFFERS) SELECT * FROM "HoldupLog" WHERE participants @> '["u1"]'::jsonb ORDER BY timestamp DESC LIMIT 1;
CREATE INDEX rob_victim_latest ON "RobLog" ("victimId",timestamp DESC) WHERE success=true;
CREATE INDEX rob_robber_latest ON "RobLog" ("robberId",timestamp DESC) WHERE success=true;
CREATE INDEX holdup_victim_latest ON "HoldupLog" ("victimId",timestamp DESC) WHERE success=true;
CREATE INDEX holdup_participants_gin ON "HoldupLog" USING gin (participants jsonb_path_ops);
ANALYZE;
\\echo CANDIDATES: only in this disposable synthetic cluster
EXPLAIN (ANALYZE,BUFFERS) SELECT * FROM "RobLog" WHERE "victimId"='u7' AND success=true ORDER BY timestamp DESC LIMIT 1;
EXPLAIN (ANALYZE,BUFFERS) SELECT * FROM "RobLog" WHERE "robberId"='u1' AND success=true ORDER BY timestamp DESC LIMIT 1;
EXPLAIN (ANALYZE,BUFFERS) SELECT * FROM "HoldupLog" WHERE "victimId"='u1' AND success=true ORDER BY timestamp DESC LIMIT 1;
EXPLAIN (ANALYZE,BUFFERS) SELECT * FROM "HoldupLog" WHERE participants @> '["u1"]'::jsonb ORDER BY timestamp DESC LIMIT 1;
`;
    const file=path.join(data,'fixture.sql');fs.writeFileSync(file,sql);
    fs.writeFileSync(out,run('psql',['-X','-w','-h','127.0.0.1','-p',String(port),'-U','bbc16_fixture','-d','postgres','-v','ON_ERROR_STOP=1','-f',file]));
    console.log('Saved synthetic query plans: '+out);
  }finally{
    if(started){run('pg_ctl',['-D',data,'-m','fast','-w','stop']);console.log('Temporary PostgreSQL stopped.');}
    // Only remove the exact mkdtemp directory created by this script.
    const target=path.resolve(data),parent=path.resolve(__dirname)+path.sep;
    if(target.startsWith(parent)&&path.basename(target).startsWith('.bbc16-pg-'))fs.rmSync(target,{recursive:true,force:true});
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
