// Words that often stand in for each other when people talk about software and work.
// A question about "hosting" should reach a note that says "deployed to". Each one counts for a fraction of an exact word.
import { stem } from './text.js';

const GROUPS = `host hosting deploy deployed server run runs live
courier carrier ship shipping shipped deliver delivery parcel
shop store storefront
pay payment paid charge checkout billing
refund return reimburse
bug error fail failed failing crash broke broken issue
fix fixed solve solved resolve repair workaround
slow latency performance timeout lag
fast quick speed
delete remove removed drop dropped
replace replaced switch switched migrate moved instead
choose chose chosen pick picked decide decided decision
reject rejected refuse avoid
like prefer prefers preference favourite favorite
staff employee team teammate colleague
boss manager lead leads head
client customer buyer
price cost fee fees rate
bill invoice receipt
login signin auth authentication password
database db table schema
test tests testing spec coverage
image photo picture
phone mobile
colour color palette theme
folder directory path
schedule scheduled cron daily weekly hourly
meeting met meet call
job work works occupation career
live lives home moved
car vehicle drive
kid kids child children son daughter
wife husband spouse married partner
holiday vacation trip travel travelled traveled
film movie
doctor hospital clinic
buy bought purchase purchased
config configuration setting settings option
library package dependency module
endpoint api route
limit cap maximum max
begin start started launch launched
finish finished complete completed done
search find lookup query
message chat text
security secure vulnerability
backup restore copy
cache cached caching
documentation docs readme guide
release version ship
own owns owner responsible charge`.split('\n').map((l) => [...new Set(l.split(' ').map(stem))]);

const map = new Map();
for (const g of GROUPS) for (const w of g) map.set(w, [...new Set([...(map.get(w) ?? []), ...g.filter((x) => x !== w)])]);
export const family = (w) => map.get(w) ?? [];
