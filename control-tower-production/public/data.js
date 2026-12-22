// Production has no demonstration, fixture, or imported business records.
const DAY=86400000, HOUR=3600000;
const statuses=['Moving','At customer','At yard','Idle','Offline'];
const PLACES=[];
const DEMO=Object.freeze({environment:'production',generatedAt:new Date().toISOString(),source:'No authorized live session',trucks:[],drivers:[],jobs:[],trips:[],events:[]});
