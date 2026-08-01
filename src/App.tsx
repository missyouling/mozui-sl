import { useState, useEffect, useRef } from 'react'
import './App.css'

const ttlOptions = [
  { label: '永久有效', value: 0 },
  { label: '1 小时', value: 3600 },
  { label: '1 天', value: 86400 },
  { label: '7 天', value: 604800 }
];

function App() {
  const [inputUrl, setInputUrl] = useState('')
  const [customSlug, setCustomSlug] = useState('') 
  const [ttlValue, setTtlValue] = useState(0) 
  const [shortLink, setShortLink] = useState('')
  const [loading, setLoading] = useState(false)
  const [copyStatus, setCopyStatus] = useState('复制链接')
  
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  
  const [toastMessage, setToastMessage] = useState('');
  const toastTimerRef = useRef<NodeJS.Timeout | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setToastMessage('');
    }, 3000);
  };

  useEffect(() => {
    const bingRandomUrl = `https://random.mozuiapp.com/?day=random&timestamp=${Date.now()}`;
    document.body.style.backgroundImage = `url('${bingRandomUrl}')`;
    document.body.style.backgroundSize = 'cover';
    document.body.style.backgroundPosition = 'center';
    document.body.style.backgroundAttachment = 'fixed';
    document.body.style.backgroundRepeat = 'no-repeat';

    // 🏆 新增：监听书签传过来的 URL 参数并自动填充
    const params = new URLSearchParams(window.location.search);
    const queryUrl = params.get('url');
    if (queryUrl) {
      setInputUrl(queryUrl);
      setTimeout(() => {
        showToast('💡 已自动填入当前网页链接');
      }, 500);
    }
  }, []);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleShorten = async () => {
    if (!inputUrl.trim()) {
      showToast('⚠️ 请输入长链接以继续');
      return; 
    }
    setLoading(true);
    try {
      const res = await fetch('/api/set-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          link: inputUrl.trim(),
          slug: customSlug.trim(),
          ttl: ttlValue === 0 ? undefined : ttlValue
        })
      });

      const data = await res.json() as { id?: string, error?: string, existingId?: string };
      const protocol = window.location.protocol;
      const host = window.location.host;

      if (data.existingId) {
        const finalLink = `${protocol}//${host}/${data.existingId}`;
        setShortLink(finalLink);
        
        navigator.clipboard.writeText(finalLink).then(() => {
          showToast('⚠️ 链接已存在，已为您自动提取并复制！');
          setCopyStatus('已复制');
        }).catch(() => {
          showToast('⚠️ 该长链接之前已生成过短链');
          setCopyStatus('复制链接');
        });
        return;
      }

      if (res.status !== 200 || data.error) {
        showToast('❌ ' + (data.error || '生成短链接失败，请稍后重试'));
        return;
      }
      
      setShortLink(`${protocol}//${host}/${data.id}`);
      setCopyStatus('复制链接'); 
      showToast('✅ 链接生成成功');
    } catch (e) {
      console.error(e);
      showToast('❌ 发生未知网络错误，请重试');
    } finally {
      setLoading(false);
    }
  };

  const handleCopy = () => {
    navigator.clipboard.writeText(shortLink).then(() => {
      setCopyStatus('已复制');
      showToast('✅ 链接已复制到剪贴板');
      setTimeout(() => setCopyStatus('复制链接'), 2000);
    });
  };

  return (
    <>
      {toastMessage && (
        <div className="toast-container">
          <div className="toast-message">{toastMessage}</div>
        </div>
      )}

      <div className="container" style={{ flexDirection: 'column', alignItems: 'center' }}>
        <div className="glass-panel" style={{ zIndex: 10 }}>
          <h1>MOZUI 短链接</h1>
          
          <div className="input-group">
            <input
              type="url"
              placeholder="此处输入或粘贴长链接..."
              value={inputUrl}
              onChange={(e) => setInputUrl(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleShorten()}
            />
            
            <div style={{ display: 'flex', gap: '12px' }}>
              <input
                type="text"
                placeholder="自定义后缀 (可选)"
                value={customSlug}
                onChange={(e) => setCustomSlug(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleShorten()}
                maxLength={20}
                style={{ flex: 1.5 }}
              />
              
              <div className="custom-select-container" ref={dropdownRef}>
                <div 
                  className={`custom-select-trigger ${isDropdownOpen ? 'active' : ''}`}
                  onClick={() => setIsDropdownOpen(!isDropdownOpen)}
                >
                  <span>{ttlOptions.find(opt => opt.value === ttlValue)?.label}</span>
                  <svg className="chevron-icon" viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="6 9 12 15 18 9"></polyline>
                  </svg>
                </div>
                
                {isDropdownOpen && (
                  <div className="custom-select-menu">
                    {ttlOptions.map((opt) => (
                      <div
                        key={opt.value}
                        className={`custom-select-option ${ttlValue === opt.value ? 'selected' : ''}`}
                        onClick={() => {
                          setTtlValue(opt.value);
                          setIsDropdownOpen(false);
                        }}
                      >
                        {opt.label}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
            
            <div className="slug-tooltip">
              * 留空默认生成 4 位随机字母。自定义支持字母、数字、- 及 _。
            </div>

            <button onClick={handleShorten} disabled={loading} className="generate-btn">
              {loading ? '正在处理...' : '生成短链接'}
            </button>
          </div>
          
          {shortLink && (
            <div className="result-fade-in">
              <div className="result">
                <p className="result-label">生成结果</p>
                
                <div className="link-box">
                  <a href={shortLink} target="_blank" rel="noopener noreferrer" className="short-link">
                    {shortLink}
                  </a>
                  <button onClick={handleCopy} className="copy-btn">
                    {copyStatus}
                  </button>
                </div>

                <div className="qr-container">
                  <img 
                    src={`https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(shortLink)}&margin=10`} 
                    alt="QR Code" 
                    className="qr-code"
                  />
                  <p className="qr-tip">手机扫码即可直接访问</p>
                  <p style={{ margin: '8px 0 0 0', fontSize: '12px', color: '#0071E3', fontWeight: 500 }}>
                    💡 在浏览器网址末尾加 + 号可查看访问统计
                  </p>
                </div>

              </div>
            </div>
          )}
        </div>
        
        <div className="footer">
          MOZUI 短链接 | GitHub: <a href="https://github.com/missyouling/mozui-sl" target="_blank" rel="noreferrer">missyouling/mozui-sl</a>
        </div>
      </div>
    </>
  )
}

export default App
