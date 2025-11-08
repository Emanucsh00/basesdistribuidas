#!/bin/bash
echo "[mongo_a_v3-init] starting mongod (rsA_v3)"
mongod --replSet rsA_v3 --bind_ip_all &
pid=$!
sleep 5
echo "[mongo_a_v3-init] trying rs.initiate"
mongosh --quiet --eval "try { rs.initiate({_id:'rsA_v3',members:[{_id:0,host:'mongo_a_v3:27017'}]}) } catch(e) { print(e); }"
wait $pid
