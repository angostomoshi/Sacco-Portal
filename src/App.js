import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import {
  FaChartPie,
  FaUserCircle,
  FaHandHoldingUsd,
  FaCoins,
  FaFileInvoiceDollar,
  FaUserFriends,
  FaUniversity,
  FaChartLine,
  FaWallet,
  FaChevronDown
} from 'react-icons/fa';
import Dashboard from './components/Dashboard';
import AdminOverview from './components/AdminOverview';
import AdminWorkspace from './components/AdminWorkspace';
import AdminLogin from './components/AdminLogin';
import AdminForgotPassword from './components/AdminForgotPassword';
import AdminActivation from './components/AdminActivation';
import MemberProfile from './components/MemberProfile';
import ApplyLoan from './components/ApplyLoan';
import DividendList from './components/DividendList';
import LoanStatement from './components/LoanStatement';
import GuarantorList from './components/GuarantorList';
import ShareCapital from './components/ShareCapital';
import ShareStatement from './components/ShareStatement';
import WithdrawableStmt from './components/WithdrawableStmt';
import DepositMpesa from './components/DepositMpesa';
import Login from './components/Login';
import CreateAccount from './components/CreateAccount';
import ChangePassword from './components/ChangePassword';
import IdleWarningModal from './components/IdleWarningModal';
import useIdleLogout from './hooks/useIdleLogout';
import useSidebarState from './hooks/useSidebarState';
import SidebarToggle from './components/SidebarToggle';
import './App.css';
import './SaccoPortalTheme.css';
import './AdminRefinement.css';
import logo from './log.png';

const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const IDLE_WARNING_MS = 60 * 1000;
const ABSOLUTE_SESSION_MS = 30 * 60 * 1000;
const STAFF_ROLES = new Set(['ADMIN', 'ADMINISTRATOR', 'SUPER_ADMIN', 'SUPERADMIN', 'LOANS_OFFICER', 'LOAN_OFFICER', 'FINANCE_OFFICER', 'COMMUNICATIONS', 'AUDITOR']);
const hasStaffRole = (role) => STAFF_ROLES.has(String(role || '').trim().toUpperCase().replace(/[ -]+/g, '_'));

const clearSession = () => {
  [
    'isAuthenticated',
    'userData',
    'memberData',
    'memberProfile',
    'userName',
    'userInitials',
    'accountNo',
    'memberNumber',
    'authToken',
    'portalRole',
    'principalType',
    'proxyAuthToken',
    'holdersName',
    'loginTimestamp',
    'savingsTransactions',
    'shareTransactions',
    'dividendTransactions',
    'guarantorTransactions',
    'withdrawableData',
    'dashboardMetrics'
  ].forEach((key) => localStorage.removeItem(key));
};

const isSessionExpired = () => {
  const loginTimestamp = Number(localStorage.getItem('loginTimestamp'));
  if (!loginTimestamp) return false;
  return Date.now() - loginTimestamp > ABSOLUTE_SESSION_MS;
};

const Sidebar = ({ isOpen, onClose }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const sidebarRef = useRef(null);
  useEffect(() => { if (sidebarRef.current) sidebarRef.current.inert = !isOpen; }, [isOpen]);

  const menuItems = [
    { path: '/', label: 'Dashboard', icon: FaChartPie },
    { path: '/profile', label: 'Member Profile', icon: FaUserCircle },
    { path: '/apply-loan', label: 'Loans & Advances', icon: FaHandHoldingUsd },
    { path: '/dividends', label: 'Dividends', icon: FaCoins },
    { path: '/loan-statement', label: 'Loan Statement', icon: FaFileInvoiceDollar },
    { path: '/guarantors', label: 'Guarantors', icon: FaUserFriends },
    { path: '/share-capital', label: 'Share Capital', icon: FaUniversity },
    { path: '/share-statement', label: 'Savings Statement', icon: FaChartLine },
    { path: '/withdrawable', label: 'Withdrawable Statement', icon: FaWallet },
    { path: '/deposit', label: 'Deposit via M-Pesa', icon: FaWallet },
    ...(hasStaffRole(localStorage.getItem('portalRole')) ? [{ path: '/admin/overview', label: 'Administration', icon: FaChartPie }] : []),
  ];

  const handleNavigation = (path) => {
    navigate(path);
    if (window.innerWidth <= 1000) onClose();
  };

  return (
    <>
      {isOpen && <button type="button" className="sidebar-overlay" aria-label="Close navigation" onClick={onClose} />}

      <aside id="member-navigation" ref={sidebarRef} aria-label="Member navigation" className={`sidebar ${isOpen ? 'open' : ''}`}>
        <div className="sidebar-header">
          <img src={logo} alt="Metropolitan Hospital Sacco" className="logo-image" />
          <p className="sidebar-kicker">Member Portal</p>
        </div>

        <nav className="nav-menu" aria-label="Main navigation">
          {menuItems.map((item) => {
            const Icon = item.icon;
            return (
            <button
              type="button"
              key={item.path}
              className={`nav-item ${location.pathname === item.path ? 'active' : ''}`}
              aria-current={location.pathname === item.path ? 'page' : undefined}
              onClick={() => handleNavigation(item.path)}
            >
              <span className="nav-icon"><Icon /></span>
              <span className="nav-label">{item.label}</span>
            </button>
          );
          })}
        </nav>
      </aside>
    </>
  );
};

const TopBar = ({ onMenuToggle, sidebarOpen }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const [userName, setUserName] = useState('');
  const [userInitials, setUserInitials] = useState('');
  const [accountNo, setAccountNo] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);

  useEffect(() => {
    const storedUserData = localStorage.getItem('userData');
    const storedUserName = localStorage.getItem('userName');
    const storedUserInitials = localStorage.getItem('userInitials');
    const storedAccountNo = localStorage.getItem('accountNo');
    const storedMemberNumber = localStorage.getItem('memberNumber');
    const storedHoldersName = localStorage.getItem('holdersName');

    setAccountNo(storedAccountNo || storedMemberNumber || '');

    if (storedUserData) {
      try {
        const userData = JSON.parse(storedUserData);
        const name = userData.holdersName || userData.name || storedHoldersName || 'Member';
        const names = name.split(' ').filter(Boolean);
        setUserName(name);
        setUserInitials(names.map((part) => part[0]).join('').toUpperCase().substring(0, 2) || 'MB');
      } catch {
        setUserName(storedUserName || 'Member');
        setUserInitials(storedUserInitials || 'MB');
      }
    } else {
      setUserName(storedUserName || 'Member');
      setUserInitials(storedUserInitials || 'MB');
    }

  }, []);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (menuRef.current && !menuRef.current.contains(event.target)) {
        setMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const pageTitles = {
    '/': 'Dashboard',
    '/profile': 'Member Profile',
    '/apply-loan': 'Loans & Advances',
    '/dividends': 'Dividends',
    '/loan-statement': 'Loan Statement',
    '/guarantors': 'Guarantors',
    '/share-capital': 'Share Capital',
    '/share-statement': 'Savings Statement',
    '/withdrawable': 'Withdrawable Statement',
    '/deposit': 'Deposit via M-Pesa',
    '/admin/overview': 'SACCO Overview'
  };

  const handleLogout = () => {
    clearSession();
    navigate('/login');
    window.location.reload();
  };

  return (
    <header className="top-bar">
      <div className="top-bar-left">
        <SidebarToggle className="mobile-menu-toggle" open={sidebarOpen} controls="member-navigation" onClick={onMenuToggle} />
        <div>
          <div className="page-title">{pageTitles[location.pathname] || 'Dashboard'}</div>
          <div className="page-subtitle">Metropolitan Hospital Sacco · Member portal</div>
        </div>
      </div>

      <div className="header-right">

        <div className="user-menu" ref={menuRef}>
          <button
            type="button"
            className={`user-dropdown ${menuOpen ? 'open' : ''}`}
            onClick={() => setMenuOpen(!menuOpen)}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            <div className="user-avatar-sm">{userInitials}</div>
            <div className="user-info">
              <div className="name">{userName}</div>
              <div className="role">Member {accountNo && `- ${accountNo}`}</div>
            </div>
            <span className="user-menu-chevron"><FaChevronDown /></span>
          </button>

          {menuOpen && (
            <div className="user-menu-panel" role="menu">
              <div className="user-menu-summary">
                <div className="user-avatar-lg">{userInitials}</div>
                <div>
                  <strong>{userName}</strong>
                  <span>{accountNo ? `Member ${accountNo}` : 'Sacco member'}</span>
                </div>
              </div>
              <button type="button" onClick={() => { setMenuOpen(false); navigate('/profile'); }}>
                View profile
              </button>
              <button type="button" onClick={handleLogout} className="logout-menu-btn">
                Log out
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};

const MainLayout = ({ children }) => {
  const [sidebarOpen, setSidebarOpen] = useSidebarState('sacco-member-sidebar', '.mobile-menu-toggle');

  return (
    <div className={`dashboard-container ${sidebarOpen ? 'sidebar-open' : 'sidebar-closed'}`}>
      <a href="#portal-content" className="sacco-skip-link">Skip to content</a>
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <div className="main-content">
        <TopBar sidebarOpen={sidebarOpen} onMenuToggle={() => setSidebarOpen(!sidebarOpen)} />
        <main id="portal-content" tabIndex={-1} className="content-wrapper">
          {children}
        </main>
      </div>
    </div>
  );
};

function App() {
  const navigate = useNavigate();
  const location = useLocation();
  const [isAuthenticated, setIsAuthenticated] = useState(() => {
    const wasAuthenticated = localStorage.getItem('isAuthenticated') === 'true';
    if (wasAuthenticated && isSessionExpired()) {
      clearSession();
      return false;
    }
    return wasAuthenticated;
  });

  const handleIdleLogout = useCallback(() => {
    clearSession();
    setIsAuthenticated(false);
    navigate('/login');
  }, [navigate]);

  useEffect(() => {
    if (!isAuthenticated) return undefined;

    const checkExpiry = () => {
      if (isSessionExpired()) {
        handleIdleLogout();
      }
    };

    checkExpiry();
    const interval = setInterval(checkExpiry, 60 * 1000);
    return () => clearInterval(interval);
  }, [isAuthenticated, handleIdleLogout]);

  const { warningSecondsLeft, stayLoggedIn } = useIdleLogout({
    idleMs: IDLE_TIMEOUT_MS,
    warningMs: IDLE_WARNING_MS,
    onIdle: handleIdleLogout,
    enabled: isAuthenticated,
  });

  const handleLogin = async () => {
    try {
      const storedMemberNumber = localStorage.getItem('memberNumber');
      const storedMemberData = localStorage.getItem('memberData');

      if (storedMemberData) {
        const memberData = JSON.parse(storedMemberData);
        const nameToUse = memberData.holdersName || memberData.name || `Member ${storedMemberNumber}`;
        const names = nameToUse.split(' ').filter(Boolean);

        localStorage.setItem('userData', storedMemberData);
        localStorage.setItem('userName', nameToUse);
        localStorage.setItem('accountNo', memberData.accNo || memberData.memberNo || storedMemberNumber);
        localStorage.setItem('holdersName', memberData.holdersName || memberData.name || '');
        localStorage.setItem('userInitials', names.map((name) => name[0]).join('').toUpperCase().substring(0, 2) || 'MB');
      } else {
        try {
          const response = await fetch(`/api/v1/member/${storedMemberNumber}`);
          if (response.ok) {
            const memberData = await response.json();
            const nameToUse = memberData.holdersName || `Member ${storedMemberNumber}`;
            const names = nameToUse.split(' ').filter(Boolean);

            localStorage.setItem('userData', JSON.stringify(memberData));
            localStorage.setItem('userName', nameToUse);
            localStorage.setItem('accountNo', memberData.accNo || storedMemberNumber);
            localStorage.setItem('holdersName', memberData.holdersName || '');
            localStorage.setItem('userInitials', names.map((name) => name[0]).join('').toUpperCase().substring(0, 2) || 'MB');
          } else {
            localStorage.setItem('userName', `Member ${storedMemberNumber}`);
            localStorage.setItem('accountNo', storedMemberNumber || '');
            localStorage.setItem('userInitials', 'MB');
            localStorage.setItem('holdersName', '');
          }
        } catch (error) {
          console.error('Error fetching member data:', error);
          localStorage.setItem('userName', `Member ${storedMemberNumber}`);
          localStorage.setItem('accountNo', storedMemberNumber || '');
          localStorage.setItem('userInitials', 'MB');
          localStorage.setItem('holdersName', '');
        }
      }

      setIsAuthenticated(true);
      navigate(hasStaffRole(localStorage.getItem('portalRole')) ? '/admin/overview' : '/');
    } catch (error) {
      console.error('Error processing login data:', error);
      localStorage.setItem('isAuthenticated', 'true');
      localStorage.setItem('userName', 'Member');
      localStorage.setItem('userInitials', 'MB');
      setIsAuthenticated(true);
      navigate(hasStaffRole(localStorage.getItem('portalRole')) ? '/admin/overview' : '/');
    }
  };

  if (!isAuthenticated) {
    return (
      <Routes>
        <Route path="/admin" element={<AdminLogin onAuthenticated={() => setIsAuthenticated(true)} />} />
        <Route path="/admin/login" element={<AdminLogin onAuthenticated={() => setIsAuthenticated(true)} />} />
        <Route path="/admin/activate" element={<AdminActivation />} />
        <Route path="/admin/forgot-password" element={<AdminForgotPassword />} />
        <Route path="/create-account" element={<CreateAccount />} />
        <Route path="/change-password" element={<ChangePassword />} />
        <Route path="*" element={
          <Login
            onLogin={handleLogin}
            onCreateAccount={() => navigate('/create-account')}
            onForgotPassword={() => navigate('/change-password')}
          />
        } />
      </Routes>
    );
  }

  if (location.pathname.startsWith('/admin')) {
    if (!hasStaffRole(localStorage.getItem('portalRole'))) {
      return <Navigate to="/" replace />;
    }
    return <>
      <AdminWorkspace onLogout={handleIdleLogout} />
      {warningSecondsLeft !== null && (
        <IdleWarningModal
          secondsLeft={warningSecondsLeft}
          onStay={stayLoggedIn}
          onLogoutNow={handleIdleLogout}
        />
      )}
    </>;
  }

  return (
    <>
      <MainLayout>
        <Routes>
          <Route path="/admin" element={hasStaffRole(localStorage.getItem('portalRole')) ? <Navigate to="/admin/overview" replace /> : <Navigate to="/" replace />} />
          <Route path="/admin/login" element={hasStaffRole(localStorage.getItem('portalRole')) ? <Navigate to="/admin/overview" replace /> : <Navigate to="/" replace />} />
          <Route path="/admin/activate" element={<AdminActivation />} />
        <Route path="/admin/forgot-password" element={<AdminForgotPassword />} />
          <Route path="/" element={<Dashboard userData={JSON.parse(localStorage.getItem('userData') || '{}')} />} />
          <Route path="/dashboard" element={<Dashboard userData={JSON.parse(localStorage.getItem('userData') || '{}')} />} />
          <Route path="/profile" element={<MemberProfile />} />
          <Route path="/apply-loan" element={<ApplyLoan />} />
          <Route path="/dividends" element={<DividendList />} />
          <Route path="/loan-statement" element={<LoanStatement />} />
          <Route path="/guarantors" element={<GuarantorList />} />
          <Route path="/share-capital" element={<ShareCapital />} />
          <Route path="/share-statement" element={<ShareStatement />} />
          <Route path="/withdrawable" element={<WithdrawableStmt />} />
          <Route path="/deposit" element={<DepositMpesa />} />
          <Route path="/admin/overview" element={hasStaffRole(localStorage.getItem('portalRole')) ? <AdminOverview /> : <Navigate to="/" replace />} />
          <Route path="/create-account" element={<CreateAccount />} />
          <Route path="/change-password" element={<ChangePassword />} />
        </Routes>
      </MainLayout>
      {warningSecondsLeft !== null && (
        <IdleWarningModal
          secondsLeft={warningSecondsLeft}
          onStay={stayLoggedIn}
          onLogoutNow={handleIdleLogout}
        />
      )}
    </>
  );
}

export default App;


