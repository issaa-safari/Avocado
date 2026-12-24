// Invented registrations and messages in the layouts the teams use.
import assert from 'node:assert/strict';
import {readReports,platesIn} from '../public/whatsapp-report.mjs';
const trucks=['KZA 101A','KZB 202B','KZC 303C'].map((plate,i)=>({id:'t'+(i+1),plate}));
let r=readReports('[22/12/2026, 15:10:02] Someone: *DATE 22/12/2026 REPORT*\nSAMPLE CONTAINERS\n1st shift\nKZA101A = 2 trips\nKZB 202B: 1c\nkzc 303 c = NIL\nTotal trips = 3',trucks);
assert.equal(r.length,1);
assert.deepEqual([r[0].kind,r[0].date,r[0].shift,r[0].totalTrips,r[0].readTrips,r[0].agrees],['report','2026-12-22','1st',3,3,true]);
assert.match(r[0].title,/SAMPLE CONTAINERS/);
assert.deepEqual(r[0].rows.map(x=>[x.truck_id,x.trips,x.units,x.unit_type,x.nil]),[['t1',2,null,'',false],['t2',1,1,'containers',false],['t3',0,null,'',true]]);
// A total that does not add up is flagged, and a wrong letter is suggested but never chosen.
r=readReports('22/12/2026 2nd shift\nKZA 101A 2 trips\nKZB 202C 1 trip\nTotal trips 5',trucks);
assert.equal(r[0].agrees,false);assert.equal(r[0].rows[1].truck_id,'');assert.equal(r[0].rows[1].suggest,'t2');
// Missing shift, impossible date and unclear lines are left for staff.
r=readReports('31/02/2026\nKZA 101A 1 trip\nsomething unclear',trucks);
assert.deepEqual([r[0].date,r[0].shift,r[0].agrees,r[0].unread],['','',null,['something unclear']]);
assert.equal(readReports('22/12/2026 allocation 1st shift\nKZA 101A',trucks)[0].kind,'allocation');
assert.deepEqual(readReports('Good morning team',trucks),[]);
assert.deepEqual(platesIn('KZA 101A, kzb202b / KZA101A and KZX 999X',trucks),{found:['t1','t2'],unknown:['KZX999X']});
console.log('WhatsApp report reader passed.');
