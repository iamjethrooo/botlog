-- Manual queue entries and explicit stop/disable always win over a lookup.
if redis.call('get', KEYS[3]) ~= '1' then return 0 end
if redis.call('exists', KEYS[2]) == 1 then return 0 end
if redis.call('llen', KEYS[1]) > 0 then return 0 end
redis.call('set', KEYS[2], ARGV[1])
return 1
