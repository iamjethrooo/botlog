import axios from 'axios';

// Public command integrations must not hang indefinitely or download unbounded responses.
export default axios.create({ timeout: 8000, maxContentLength: 2_000_000, maxBodyLength: 2_000_000, maxRedirects: 3 });
