/**
 * IT Admin Dashboard
 * The IT Publisher is now the acting system administrator.
 * This dashboard merges admin oversight + publishing capabilities.
 * It re-uses the full admin panel implementation with the role rebadged as "IT Admin".
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  useWindowDimensions,
  FlatList,
  Modal,
  ScrollView,
  Image,
  Platform,
  Animated,
  Alert,
  ActivityIndicator,
} from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as DocumentPicker from 'expo-document-picker';
import { Ionicons } from '@expo/vector-icons';
import { DashboardShell } from '../../../components/DashboardShell';
import { PaginationControl } from '../../../components/ui/PaginationControl';
import { useAuthStore, getAvatarColors } from '../../../store/auth';
import { Card } from '../../../components/ui/Card';
import { useThemeStore } from '../../../store/theme';
import { dashboardApi, postsApi, usersApi, departmentsApi, rolesApi, auditLogsApi, publishingApi, tokenSettingsApi, authApi, emailSettingsApi, apiTokensApi, resolveImageUrl, programHeadsApi, ProgramHeadData } from '../../../services/api';
import { Colors, FontSize, FontWeight, Spacing, BorderRadius } from '../../../constants/theme';
import { usePolicyStore } from '../../../store/policy';
import { FormattedText } from '../../../components/ui/FormattedText';
import { RichTextEditor } from '../../../components/ui/RichTextEditor';
import { AISettingsPanel } from '../../../components/AISettingsPanel';
import { triggerCsvDownload } from '../../../utils/export';
import { signalPostflowReady } from '../../../utils/postflowReady';
import { usePrefetchAllTabs } from '../../../utils/usePrefetchAllTabs';
import { stripEmojis } from '../../../utils/textFilters';
import { ProfilePictureCropperModal } from '../../../components/ui/ProfilePictureCropperModal';
import { FacebookMediaGrid, getImageUrisFromMedia } from '../../../components/social/FacebookMediaGrid';
import { InstagramMediaCarousel } from '../../../components/social/InstagramMediaCarousel';
import * as XLSX from 'xlsx';
import { JMCFI_EXCEL_TEMPLATE_BASE64 } from '../../../constants/excelTemplateBase64';

interface StatCardProps {
  label: string;
  value: string | number;
  icon: keyof typeof Ionicons.glyphMap;
  iconColor: string;
  iconBgColor: string;
  badgeText?: string;
  badgeColor?: string;
  badgeBgColor?: string;
  valueColor?: string;
}

const CustomStatCard: React.FC<StatCardProps> = ({
  label, value, icon, iconColor, iconBgColor,
  badgeText, badgeColor = Colors.textSecondary,
  badgeBgColor = Colors.background, valueColor = Colors.textPrimary,
}) => (
  <Card style={styles.statCard}>
    <View style={styles.statCardHeader}>
      <View style={[styles.statIconContainer, { backgroundColor: iconBgColor }]}>
        <Ionicons name={icon} size={20} color={iconColor} />
      </View>
      {badgeText && (
        <View style={[styles.statBadge, { backgroundColor: badgeBgColor }]}>
          <Text style={[styles.statBadgeText, { color: badgeColor }]}>{badgeText}</Text>
        </View>
      )}
    </View>
    <View style={styles.statCardContent}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={[styles.statValue, { color: valueColor }]}>{value}</Text>
    </View>
  </Card>
);

// ── Role picker: 3 friendly categories shown to admins ──
// The DB stores granular roles; category + department maps to the exact role.
const ROLE_CATEGORIES = [
  { label: 'Admin', value: 'admin' },
  { label: 'Approver', value: 'approver' },
  { label: 'Requestor', value: 'requestor' },
];

const STATIC_DEPARTMENTS = {
  admin: 'Information Technology Office',
  vicePresident: 'Vice President of Academic Affairs',
  vicePresidentLegacy: 'Vice President for Academic Affairs',
  imc: 'Integrated Marketing Communications',
  imcLegacy: 'Institutional Marketing Communication',
};

const normalizeDepartmentName = (department?: string): string =>
  String(department || '').trim().toLowerCase().replace(/\s+/g, ' ');

const isInformationTechnologyOffice = (department?: string): boolean =>
  normalizeDepartmentName(department) === normalizeDepartmentName(STATIC_DEPARTMENTS.admin);

const isVicePresidentDepartment = (department: string): boolean => {
  const normalized = normalizeDepartmentName(department);
  return normalized === normalizeDepartmentName(STATIC_DEPARTMENTS.vicePresident)
    || normalized === normalizeDepartmentName(STATIC_DEPARTMENTS.vicePresidentLegacy);
};

const isImcDepartment = (department: string): boolean => {
  const norm = normalizeDepartmentName(department);
  return norm.includes('integrated marketing') ||
         norm.includes('institutional marketing') ||
         norm.includes('marketing communication') ||
         norm === 'imc' ||
         norm === 'imc/qa' ||
         norm === 'imc / qa';
};

const isStaticSystemDepartment = (department: any): boolean => {
  const names = [department?.display_name, department?.name];
  return names.some((name) =>
    isInformationTechnologyOffice(name) || isVicePresidentDepartment(String(name || '')) || isImcDepartment(String(name || ''))
  );
};

const isLegacyInformationTechnologyDepartment = (department: any): boolean => {
  const legacyDepartmentNames = new Set([
    'department_of_information_technology',
    'department of information technology',
  ]);
  const name = normalizeDepartmentName(department?.name);
  const displayName = normalizeDepartmentName(department?.display_name);
  return legacyDepartmentNames.has(name) || legacyDepartmentNames.has(displayName);
};

const isCollegeDepartment = (department: any): boolean =>
  Boolean(department && !department.is_system && !isStaticSystemDepartment(department) && !isLegacyInformationTechnologyDepartment(department));

const resolvePublicAssetUrl = (url?: string | null): string | null => {
  if (!url) return null;
  if (typeof window === 'undefined') return url;

  try {
    const parsed = new URL(url, window.location.origin);
    if (['localhost', '127.0.0.1', '0.0.0.0'].includes(parsed.hostname)) {
      return `${window.location.origin}${parsed.pathname}${parsed.search}`;
    }
    return parsed.href;
  } catch (_) {
    return url.startsWith('/') ? `${window.location.origin}${url}` : url;
  }
};

// Map a granular DB role to its friendly category
const roleCategoryOf = (role: string): string => {
  if (role === 'it_publisher' || role === 'it_admin') return 'admin';
  if (role === 'office_head' || role === 'vice_president' || role === 'imc_qa_checker') return 'approver';
  return 'requestor'; // requestor, content_requestor, or unknown -> safest
};

// Map category + department -> exact granular role to assign (mirrors backend)
const granularRoleFor = (category: string, department: string): string => {
  if (category === 'admin') return 'it_publisher';
  if (category === 'requestor') return 'requestor';
  // approver -> department picks the sub-role
  if (isImcDepartment(department)) return 'imc_qa_checker';
  if (department === 'Office of the President' || isVicePresidentDepartment(department)) return 'vice_president';
  return 'office_head';
};

// Departments are role-scoped: each department carries which roles may use it.
// This keeps each role's pool independent — adding/deleting in one role never
// touches another role's departments.
const departmentsForRole = (category: string, departments: any[]): any[] => {
  if (category === 'admin') {
    return departments.filter(d => isInformationTechnologyOffice(d.display_name) || isInformationTechnologyOffice(d.name));
  }

  if (category === 'approver') {
    return departments.filter(d => isVicePresidentDepartment(d.display_name || d.name) || isImcDepartment(d.display_name || d.name) || isCollegeDepartment(d));
  }

  return departments.filter(isCollegeDepartment);
};

const shouldShowLogoUploadTile = (department: any): boolean => {
  return isCollegeDepartment(department);
};

// Auto-suggested position for category + department (mirrors backend)
const autoPositionFor = (category: string, department: string): string => {
  if (category === 'admin') return 'IT Administrator';
  if (category === 'approver') return 'Approver';
  if (category === 'requestor') return 'Requestor';
  return '';
};

const ANALYTICS_PERIOD_OPTIONS = [
  { value: 'this_month', label: 'This Month' },
  { value: 'last_month', label: 'Last Month' },
  { value: '3_months', label: 'Last 3 Months' },
  { value: 'this_year', label: 'This Year' },
  { value: 'all_time', label: 'All Time' },
  { value: 'custom', label: 'Custom Range' },
];

const DEFAULT_EMAIL_TEMPLATE_ROWS: { label: string; value: string }[] = [
  { label: 'Title', value: 'Annual Student Orientation 2026' },
  { label: 'Category', value: 'Announcement' },
  { label: 'Published Platforms', value: 'Facebook' },
  { label: 'Published At', value: 'Nov 17, 2026 08:32 PM' },
  { label: 'Facebook Post ID', value: '122125475451447703' },
];

type EmailScenarioKey = 'published' | 'approved' | 'revision' | 'rejected' | 'failed';

const EMAIL_SCENARIO_PRESETS: Record<
  EmailScenarioKey,
  {
    label: string;
    badge: string;
    badgeBg: string;
    badgeText: string;
    greeting: string;
    body: string;
    button: string;
    rows: { label: string; value: string }[];
  }
> = {
  published: {
    label: 'Published',
    badge: 'PUBLISHED — SOCIAL MEDIA',
    badgeBg: '#EDE9FE',
    badgeText: '#581C87',
    greeting: 'Hello System,',
    body: 'The following post has been successfully published to the target institutional platforms.',
    button: 'View in Dashboard',
    rows: DEFAULT_EMAIL_TEMPLATE_ROWS,
  },
  approved: {
    label: 'Approved',
    badge: 'APPROVED — IMC',
    badgeBg: '#DCFCE7',
    badgeText: '#166534',
    greeting: 'Hello Juan,',
    body: 'Your post request has received final approval from IMC and has been scheduled for institutional publishing.',
    button: 'View in Dashboard',
    rows: [
      { label: 'Title', value: 'Annual Student Orientation 2026' },
      { label: 'Approved by', value: 'IMC — Angela Cruz' },
      { label: 'Category', value: 'Institutional Announcement' },
      { label: 'Target Platforms', value: 'Facebook, Instagram' },
      { label: 'Approved At', value: 'Nov 17, 2026 08:30 PM' },
    ],
  },
  revision: {
    label: 'Revision',
    badge: 'ACTION REQUIRED — REVISION',
    badgeBg: '#FEF3C7',
    badgeText: '#92400E',
    greeting: 'Hello Prof. Juan Dela Cruz,',
    body: 'Your post announcement is currently under review and requires minor updates before it can proceed.',
    button: 'Edit & Resubmit Post',
    rows: [
      { label: 'Title', value: 'Annual Student Orientation 2026' },
      { label: 'Department', value: 'College of Information Technology' },
      { label: 'Category', value: 'Event Announcement' },
      { label: 'Revision Notes', value: 'Please update the venue to Main Auditorium.' },
      { label: 'Target Platforms', value: 'Facebook, Instagram' },
    ],
  },
  rejected: {
    label: 'Rejected',
    badge: 'POST REQUEST REJECTED',
    badgeBg: '#EDE9FE',
    badgeText: '#4338CA',
    greeting: 'Hello Prof. Juan Dela Cruz,',
    body: 'Your submitted post announcement was reviewed by the approver and requires changes before resubmission.',
    button: 'View Rejection Details',
    rows: [
      { label: 'Title', value: 'Annual Student Orientation 2026' },
      { label: 'Rejected by', value: 'Department Head — Ruel Arana' },
      { label: 'Category', value: 'Announcement' },
      { label: 'Reason', value: 'Please attach the official high-resolution flyer.' },
      { label: 'Target Platforms', value: 'Facebook, Instagram' },
    ],
  },
  failed: {
    label: 'Publish Failed',
    badge: 'AUTO-PUBLISH FAILED / ACTION REQUIRED',
    badgeBg: '#FEE2E2',
    badgeText: '#B91C1C',
    greeting: 'Hello IT Administrator,',
    body: 'The system failed to automatically broadcast this post to the configured platforms. Manual intervention is required.',
    button: 'Open Dashboard & Publish',
    rows: [
      { label: 'Title', value: 'Campus Career Fair 2026' },
      { label: 'Department', value: 'BSA' },
      { label: 'Target Platforms', value: 'Facebook, Instagram' },
      { label: 'Error Reason', value: 'Instagram credentials are not configured.' },
    ],
  },
};

const getInitialUsers = (): any[] => [];
const getInitialDepartments = (): any[] => [];
const getInitialAuditLogs = (): any[] => [];
const getInitialTokensCache = (): {
  tokens?: Record<string, string>;
  connections?: Record<string, boolean>;
  last_updated?: string;
} | null => null;

const saveTokensToCache = (_tokens: Record<string, string>, _connections: Record<string, boolean>, _lastUpdated?: string) => {};

export default function ITAdminDashboard() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const { user, setUser } = useAuthStore();
  const greetingUserName = user?.name || user?.full_name || (user?.first_name ? `${user.first_name} ${user.last_name || ''}`.trim() : '') || 'Administrator';
  const queryClient = useQueryClient();
  const isDarkMode = useThemeStore((s) => s.isDarkMode);

  // Tab state: 'overview' | 'user-management' | 'all-posts' | 'approval-queue' | 'policy-rules' | 'account-settings'
  const params = useLocalSearchParams();
  const normalizeTab = (t?: string): string => {
    if (!t) return 'overview';
    if (t === 'account') return 'account-settings';
    if (t === 'email') return 'email-settings';
    if (t === 'policy') return 'policy-rules';
    if (t === 'audit') return 'audit-logs';
    return t;
  };
  const [activeTab, setActiveTab] = useState(normalizeTab(params.tab as string));

  useEffect(() => {
    if (params.tab) {
      const norm = normalizeTab(params.tab as string);
      if (norm !== activeTab) {
        setActiveTab(norm);
      }
    }
  }, [params.tab]);

  const handleTabChange = (tab: string) => {
    setActiveTab(tab);
    router.setParams({ tab });
  };

  const {
    policySections, effectiveDate, lastUpdatedDate,
    fetchPolicy, updatePolicy, isLoading: isPolicyLoading
  } = usePolicyStore();

  const [editableEffectiveDate, setEditableEffectiveDate] = useState('');
  const [editableLastUpdatedDate, setEditableLastUpdatedDate] = useState('');
  const [editableSections, setEditableSections] = useState<any[]>([]);
  const [policySearchQuery, setPolicySearchQuery] = useState('');
  const [emailSettingsSearchQuery, setEmailSettingsSearchQuery] = useState('');

  // ── API Tokens Logic ──
  const fetchApiTokens = async () => {
    try {
      const res = await (apiTokensApi as any).list();
      setApiTokens(res.data.data || []);
    } catch (e) {
      console.log('Failed to fetch API tokens', e);
    }
  };

  const generateApiToken = async () => {
    if (!newTokenName.trim()) {
      Alert.alert('Error', 'Please provide a name for the token.');
      return;
    }
    try {
      const res = await (apiTokensApi as any).create(newTokenName.trim());
      setGeneratedToken(res.data.data);
      setNewTokenName('');
      fetchApiTokens();
    } catch (e: any) {
      Alert.alert('Error', e?.response?.data?.message || e?.message || 'Failed to generate token.');
    }
  };

  const requestRevokeToken = (id: number) => {
    setRevokeConfirmId(id);
  };

  const executeRevokeToken = async () => {
    if (!revokeConfirmId) return;
    const id = revokeConfirmId;
    setRevokeConfirmId(null);
    const previousTokens = [...apiTokens];
    
    try {
      // Optimistic UI update for immediate feedback
      setApiTokens(prev => prev.filter(t => t.id !== id));
      
      await (apiTokensApi as any).revoke(id);
      // Fetch again in background to ensure sync
      fetchApiTokens();
    } catch (e: any) {
      // Rollback if failed
      setApiTokens(previousTokens);
      const errorMsg = e?.response?.data?.message || e?.message || 'Failed to revoke token.';
      // We can use Alert.alert here for errors since it's just a message (1 button)
      Alert.alert('Error', errorMsg);
    }
  };

  useEffect(() => {
    if (user) {
      fetchApiTokens();
    }
  }, [user]);

  const [isEditingPolicyMode, setIsEditingPolicyMode] = useState(false);

  useEffect(() => { 
    fetchPolicy();
  }, []);
  useEffect(() => {
    if (policySections) setEditableSections(JSON.parse(JSON.stringify(policySections)));
    if (effectiveDate) setEditableEffectiveDate(effectiveDate);
    if (lastUpdatedDate) setEditableLastUpdatedDate(lastUpdatedDate);
  }, [policySections, effectiveDate, lastUpdatedDate]);

  const [apiTokens, setApiTokens] = useState<any[]>([]);
  const [newTokenName, setNewTokenName] = useState('');
  const [generatedToken, setGeneratedToken] = useState<{name: string, plain_text_token: string} | null>(null);
  const [revokeConfirmId, setRevokeConfirmId] = useState<number | null>(null);
  const [showApiDocs, setShowApiDocs] = useState(false);

  // ── Loading state ──
  const { data: initDataRes, isLoading, refetch: refetchInitData } = useQuery({
    queryKey: ['adminInitData'], 
    queryFn: () => dashboardApi.getInitData(), 
    refetchInterval: 5000,
    refetchOnWindowFocus: true,
    refetchIntervalInBackground: true,
    staleTime: 5000
  });
  const isInitialLoading = isLoading;

  // Pre-fetch ALL tab data in parallel while skeleton is showing
  // so every tab is instantly ready when the skeleton hides
  const rawRole = (user?.roles && user.roles[0]) || user?.role || 'it_admin';
  usePrefetchAllTabs(rawRole, isInitialLoading);

  // Signal the HTML loading shell to fade out into real dashboard content
  useEffect(() => {
    signalPostflowReady();
  }, []);
  const [stats, setStats] = useState<any>(null);
  const [activities, setActivities] = useState<any[]>([]);
  const [users, setUsers] = useState<any[]>(getInitialUsers);
  const [auditLogs, setAuditLogs] = useState<any[]>(getInitialAuditLogs);
  const [departmentsList, setDepartmentsList] = useState<any[]>(getInitialDepartments);
  const [rolesList, setRolesList] = useState<{ label: string, value: string }[]>(ROLE_CATEGORIES);
  const [analyticsPeriod, setAnalyticsPeriod] = useState('all_time');
  const [analyticsOverview, setAnalyticsOverview] = useState<any>({
    totalVolume: '0',
    avgVelocity: '0 hrs',
    complianceRate: '0%',
    activeUsers: '0',
    departmentBreakdown: [],
    platformStats: [],
    contentPublished: '0',
    pendingApproval: '0',
    monthsData: [],
    platformReach: { facebook: 0, instagram: 0, other: 0 }
  });
  const [publishingPostId, setPublishingPostId] = useState<string | number | null>(null);

  const handleAction = (type: string, title: string) => {
    alert(`IT Action: "${type}" executed for post:\n"${title}"`);
  };

  const canPublishStatus = (status?: string) => status === 'approved' || status === 'scheduled' || status === 'publish_failed' || status === 'partially_published';
  const isPublishedLikeStatus = (status?: string) => status === 'published' || status === 'approved';
  const isPartiallyPublishedStatus = (status?: string) => status === 'partially_published';
  const isFailedLikeStatus = (status?: string) => status === 'rejected' || status === 'returned_for_revision' || status === 'publish_failed';
  const isProcessingLikeStatus = (status?: string) => status === 'publishing' || status === 'scheduled';
  const statusBadgeStyle = (status?: string) => {
    if (isPublishedLikeStatus(status)) return { backgroundColor: '#DCFCE7', color: '#16A34A' };
    if (isPartiallyPublishedStatus(status)) return { backgroundColor: '#FEF3C7', color: '#D97706' };
    if (isFailedLikeStatus(status)) return { backgroundColor: '#FEE2E2', color: '#DC2626' };
    if (isProcessingLikeStatus(status)) return { backgroundColor: '#DBEAFE', color: '#2563EB' };
    return { backgroundColor: '#F1F5F9', color: '#64748B' };
  };

  // ── Animated spinner rotation ──
  const spinAnim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!isInitialLoading) return;
    const animation = Animated.loop(
      Animated.timing(spinAnim, {
        toValue: 1,
        duration: 1000,
        useNativeDriver: false,
      })
    );
    animation.start();
    return () => animation.stop();
  }, [isInitialLoading, spinAnim]);
  const spinInterpolation = spinAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  });

  // Query moved up

  useEffect(() => {
    if (initDataRes?.data) {
      const data = initDataRes.data;
      if (data.posts) {
        let posts = data.posts;
        if (posts && !Array.isArray(posts) && posts.data) posts = posts.data;
        processPostsData(posts);
      }
      if (data.stats) setStats(data.stats);
      if (data.activities) setActivities(data.activities);
    }
  }, [initDataRes]);

  // ── Process posts into the three component state arrays ──
  const mapSinglePostToTableRow = React.useCallback((p: any) => {
    const checklist = p?.imc_branding_checklist || null;
    const effectiveMedia = (checklist?.has_replacement_media && Array.isArray(checklist?.final_media) && checklist.final_media.length > 0)
      ? checklist.final_media
      : (Array.isArray(p?.media) ? p.media : []);
    const deptName = typeof p.requestor?.department === 'string'
      ? p.requestor.department
      : (p.requestor?.department?.display_name || p.requestor?.department?.name || p.department?.display_name || p.department?.name || 'Unknown');
    const requestorName = p.requestor?.full_name
      || [p.requestor?.first_name, p.requestor?.last_name].filter(Boolean).join(' ').trim()
      || 'Unknown';
    const normalizedPlatforms = Array.isArray(p.target_platforms)
      ? p.target_platforms.map((t: any) => typeof t === 'string' ? t.toLowerCase() : String(t || '').toLowerCase()).filter(Boolean)
      : (Array.isArray(p.platforms)
          ? p.platforms.map((pl: any) => typeof pl === 'string' ? pl.toLowerCase() : String(pl?.platform || '').toLowerCase()).filter(Boolean)
          : []);
    const featuredImage = Array.isArray(effectiveMedia)
      ? (effectiveMedia.find((m: any) => m?.is_featured && (m?.type === 'image' || String(m?.mime_type || '').startsWith('image/')))?.url
         || effectiveMedia.find((m: any) => m?.is_featured)?.url
         || effectiveMedia.find((m: any) => m?.type === 'image' || String(m?.mime_type || '').startsWith('image/'))?.url
         || effectiveMedia[0]?.url
         || null)
      : null;

    return {
      id: p.id.toString(),
      title: p.title || 'Untitled',
      routing_type: p.routing_type || (p as any).routingType || 'standard',
      imc_branding_checklist: checklist,
      refined_caption: checklist?.refined_caption || null,
      original_caption: checklist?.original_caption || null,
      media: effectiveMedia,
      department: deptName,
      requestedBy: requestorName,
      author: requestorName,
      category: (p.other_category_name && ['other', 'others'].includes(String(p.category?.name || p.category || '').toLowerCase()))
        ? p.other_category_name
        : (p.other_category_name || p.category?.name || (typeof p.category === 'string' ? p.category : 'General')),
      other_category_name: p.other_category_name || null,
      preferred_schedule_at: p.preferred_schedule_at || null,
      status: p.status_label || p.status,
      statusLabel: (p.status || '').toUpperCase().replace(/_/g, ' '),
      rawStatus: p.status || 'draft',
      reviewer: p.status,
      platforms: normalizedPlatforms,
      requestedOn: p.created_at ? new Date(p.created_at).toLocaleDateString() : '',
      requestedTime: p.created_at ? new Date(p.created_at).toLocaleTimeString() : '',
      timeAgo: p.created_at ? new Date(p.created_at).toLocaleDateString() : '',
      rawDate: p.created_at ? new Date(p.created_at).toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
      image: featuredImage,
      rawPost: p,
    };
  }, []);

  function processPostsData(posts: any[]) {
    const mappedTable = posts.map(mapSinglePostToTableRow);
    const mappedAll = mappedTable.map((row: any) => ({
      ...row,
      status: (row.rawStatus || '').toLowerCase(),
    }));
    setAllMockPosts(mappedAll);
    setMockTablePosts(mappedTable);
  }

  // ── Lazy Loader State ──
  const [usersLoaded, setUsersLoaded] = useState(() => getInitialUsers().length > 0);
  const [overviewLoaded, setOverviewLoaded] = useState(false);
  const [auditLoaded, setAuditLoaded] = useState(() => getInitialAuditLogs().length > 0);
  const [auditLoading, setAuditLoading] = useState(false);

  // ── Pre-populate ALL modules on initial load ──
  // When admin logs in or reloads, all tabs (users, audit logs, analytics, depts, tokens)
  // are fetched and populated into memory in parallel so visiting other tabs never shows loading!
  useEffect(() => {
    // 1. Analytics
    dashboardApi.getAnalyticsOverview({ period: analyticsPeriod }).then(res => {
      if (res.data?.data) {
        setAnalyticsOverview(res.data.data);
        setOverviewLoaded(true);
      }
    }).catch(() => {});

    // 2. Audit Logs
    auditLogsApi.list({ per_page: 100 }).then(res => {
      if (res.data?.data) {
        setAuditLogs(res.data.data);
        setAuditLoaded(true);
      }
    }).catch(() => {});

    // 3. User Management
    usersApi.list().then(res => {
      const raw = res.data?.data;
      if (raw && Array.isArray(raw)) {
        const mappedUsers = raw.map((u: any) => ({
          ...u,
          role: u.roles && u.roles.length > 0 ? u.roles[0] : 'requestor',
          created_at: new Date(u.created_at).toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' })
        }));
        setUsers(mappedUsers);
        setUsersLoaded(true);
      }
    }).catch(() => {});

    // 4. Roles & Departments
    departmentsApi.list().then(res => {
      const fetchedDepts = res.data?.data;
      if (fetchedDepts && fetchedDepts.length > 0) {
        const mapped = fetchedDepts.map((d: any) => ({ ...d }));
        setDepartmentsList(mapped);
      }
    }).catch(() => {});

    // 5. Preload Social & AI Tokens for Tab [tokens] so it's 100% instant
    tokenSettingsApi.get().then(res => {
      const t = res.data?.tokens || {};
      const conns = res.data?.connections || {};
      const updated = res.data?.last_updated || 'Never';
      setSavedTokenFields(t);
      setVerifiedConnections(conns);
      setTokenFields(prev => ({
        ...prev,
        facebook_page_id: t.facebook_page_id || '',
        facebook_access_token: t.facebook_access_token || '',
        instagram_business_account_id: t.instagram_business_account_id || '',
        instagram_access_token: t.instagram_access_token || '',
        wordpress_url: t.wordpress_url || '',
        wordpress_username: t.wordpress_username || '',
        wordpress_app_password: t.wordpress_app_password || '',
      }));
      setTokenLastUpdated(updated);
    }).catch(() => {});

    tokenSettingsApi.getAI().then(res => {
      // AI settings loaded
    }).catch(() => {});
  }, []);

  // Background silent revalidation on visiting user-management tab
  useEffect(() => {
    if (activeTab === 'user-management') {
      usersApi.list().then(res => {
        const raw = res.data?.data;
        if (raw && Array.isArray(raw)) {
          const mappedUsers = raw.map((u: any) => ({
            ...u,
            role: u.roles && u.roles.length > 0 ? u.roles[0] : 'requestor',
            created_at: new Date(u.created_at).toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' })
          }));
          setUsers(mappedUsers);
        }
      }).catch(() => {});
    }
  }, [activeTab]);

  // Refresh analytics when switching to the analytics tab
  useEffect(() => {
    if (activeTab === 'analytics') {
      if (analyticsPeriod === 'custom' && !analyticsCustomStartDate && !analyticsCustomEndDate) {
        return;
      }
      dashboardApi.getAnalyticsOverview({
        period: analyticsPeriod,
        ...(analyticsPeriod === 'custom' ? {
          start_date: analyticsCustomStartDate || undefined,
          end_date: analyticsCustomEndDate || undefined,
        } : {}),
      }).then(res => {
        if (res.data?.data) {
          setAnalyticsOverview(res.data.data);
          setOverviewLoaded(true);
        }
      }).catch(() => {});
    }
  }, [activeTab]);


  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserFirstName, setNewUserFirstName] = useState('');
  const [newUserLastName, setNewUserLastName] = useState('');
  const [newUserErrors, setNewUserErrors] = useState<{
    firstName?: string;
    lastName?: string;
    email?: string;
    password?: string;
    role?: string;
    department?: string;
  }>({});

  const [newUserRole, setNewUserRole] = useState('requestor');
  const [newUserDepartment, setNewUserDepartment] = useState('');
  const [newUserPosition, setNewUserPosition] = useState('');
  const [uploadingDeptId, setUploadingDeptId] = useState<number | null>(null);

  // ── Department Logos Horizontal Mouse Drag & Scroll State ──
  const deptLogosScrollRef = useRef<ScrollView>(null);
  const isDraggingDeptLogos = useRef(false);
  const deptLogosDragMoved = useRef(false);
  const deptLogosStartX = useRef(0);
  const deptLogosScrollLeft = useRef(0);
  const [canScrollDeptLeft, setCanScrollDeptLeft] = useState(false);
  const [canScrollDeptRight, setCanScrollDeptRight] = useState(false);
  const [isDeptDragging, setIsDeptDragging] = useState(false);

  const checkDeptLogosScroll = () => {
    if (Platform.OS === 'web' && deptLogosScrollRef.current) {
      const node = (deptLogosScrollRef.current as any)?.getScrollableNode?.() || (deptLogosScrollRef.current as any);
      if (node) {
        setCanScrollDeptLeft(node.scrollLeft > 6);
        setCanScrollDeptRight(node.scrollLeft < node.scrollWidth - node.clientWidth - 6);
      }
    }
  };

  const handleDeptScrollBy = (offset: number) => {
    if (Platform.OS === 'web' && deptLogosScrollRef.current) {
      const node = (deptLogosScrollRef.current as any)?.getScrollableNode?.() || (deptLogosScrollRef.current as any);
      if (node && typeof node.scrollBy === 'function') {
        node.scrollBy({ left: offset, behavior: 'smooth' });
        setTimeout(checkDeptLogosScroll, 250);
        return;
      }
    }
    deptLogosScrollRef.current?.scrollTo({ x: offset > 0 ? 300 : 0, animated: true });
  };

  // Enable mouse cursor drag-to-scroll and mouse wheel scrolling on desktop web
  useEffect(() => {
    if (Platform.OS !== 'web' || activeTab !== 'user-management') return;

    const cleanupFns: (() => void)[] = [];

    const timer = setTimeout(() => {
      const node = (deptLogosScrollRef.current as any)?.getScrollableNode?.() || (deptLogosScrollRef.current as any);
      if (!node || !node.addEventListener) return;

      checkDeptLogosScroll();
      node.style.cursor = 'grab';
      node.style.userSelect = 'none';
      node.style.webkitUserSelect = 'none';

      const onWheel = (e: WheelEvent) => {
        if (e.deltaY !== 0 || e.deltaX !== 0) {
          node.scrollLeft += e.deltaY !== 0 ? e.deltaY : e.deltaX;
          checkDeptLogosScroll();
        }
      };

      const onMouseDown = (e: MouseEvent) => {
        if (e.button !== 0) return;
        isDraggingDeptLogos.current = true;
        deptLogosDragMoved.current = false;
        deptLogosStartX.current = e.pageX;
        deptLogosScrollLeft.current = node.scrollLeft;
        node.style.cursor = 'grabbing';
        setIsDeptDragging(true);
      };

      const onMouseMove = (e: MouseEvent) => {
        if (!isDraggingDeptLogos.current) return;
        const diff = e.pageX - deptLogosStartX.current;
        if (Math.abs(diff) > 4) {
          deptLogosDragMoved.current = true;
        }
        node.scrollLeft = deptLogosScrollLeft.current - diff;
        checkDeptLogosScroll();
      };

      const onMouseUp = () => {
        if (isDraggingDeptLogos.current) {
          isDraggingDeptLogos.current = false;
          node.style.cursor = 'grab';
          setIsDeptDragging(false);
          if (deptLogosDragMoved.current) {
            setTimeout(() => {
              deptLogosDragMoved.current = false;
            }, 100);
          }
        }
      };

      const onScroll = () => {
        checkDeptLogosScroll();
      };

      node.addEventListener('wheel', onWheel, { passive: true });
      node.addEventListener('mousedown', onMouseDown);
      node.addEventListener('scroll', onScroll, { passive: true });
      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', onMouseUp);

      cleanupFns.push(() => {
        node.removeEventListener('wheel', onWheel);
        node.removeEventListener('mousedown', onMouseDown);
        node.removeEventListener('scroll', onScroll);
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
      });
    }, 120);

    return () => {
      clearTimeout(timer);
      cleanupFns.forEach((fn) => fn());
    };
  }, [activeTab, departmentsList]);

  // Filtered dept list based on selected role category (Admin/Approver/Requestor)
  const filteredDepts = React.useMemo(() => {
    return departmentsForRole(newUserRole, departmentsList);
  }, [newUserRole, departmentsList]);
  const selectedDepartment = React.useMemo(() => {
    return departmentsList.find(d => d.display_name === newUserDepartment);
  }, [departmentsList, newUserDepartment]);

  // Keep track of previous role so department only defaults when role changes
  const prevUserRoleRef = React.useRef(newUserRole);

  // Auto-reset department only when role changes to an incompatible role, or initially empty
  React.useEffect(() => {
    const roleChanged = prevUserRoleRef.current !== newUserRole;
    prevUserRoleRef.current = newUserRole;

    if (filteredDepts.length === 0) {
      setNewUserDepartment('');
      setNewUserPosition('');
      return;
    }

    const isCurrentAllowed = filteredDepts.some(d => d.display_name === newUserDepartment);

    // Only switch to default if the role changed and the current department is invalid, or if empty
    if ((roleChanged && !isCurrentAllowed) || !newUserDepartment) {
      const nextDepartment = filteredDepts[0]?.display_name || '';
      setNewUserDepartment(nextDepartment);
      setNewUserPosition(autoPositionFor(newUserRole, nextDepartment));
    }
  }, [newUserRole, filteredDepts, newUserDepartment]);

  // Auto-fill position when department changes
  React.useEffect(() => {
    setNewUserPosition(autoPositionFor(newUserRole, newUserDepartment));
  }, [newUserRole, newUserDepartment]);

  // ── Program Head Management State & Handlers ──
  const [departmentProgramHeads, setDepartmentProgramHeads] = useState<ProgramHeadData[]>([]);
  const [isLoadingProgramHeads, setIsLoadingProgramHeads] = useState(false);
  const [isAddProgramHeadModalOpen, setIsAddProgramHeadModalOpen] = useState(false);
  const [isEditProgramHeadModalOpen, setIsEditProgramHeadModalOpen] = useState(false);
  const [editingProgramHead, setEditingProgramHead] = useState<ProgramHeadData | null>(null);
  const [isDeleteProgramHeadModalOpen, setIsDeleteProgramHeadModalOpen] = useState(false);
  const [deletingProgramHead, setDeletingProgramHead] = useState<ProgramHeadData | null>(null);
  const [isSubmittingProgramHead, setIsSubmittingProgramHead] = useState(false);

  // Form Fields
  const [phFormName, setPhFormName] = useState('');
  const [phFormProgramName, setPhFormProgramName] = useState('');
  const [phFormEmail, setPhFormEmail] = useState('');
  const [phFormPhone, setPhFormPhone] = useState('');
  const [phFormOrderIndex, setPhFormOrderIndex] = useState(1);
  const [phFormUserId, setPhFormUserId] = useState<number | null>(null);
  const [phFormIsActive, setPhFormIsActive] = useState(true);
  const [phFormErrors, setPhFormErrors] = useState<{ name?: string; program_name?: string }>({});

  // Department & Program Head Dropdown States
  const [isDeptDropdownOpen, setIsDeptDropdownOpen] = useState(false);
  const deptDropdownRef = useRef<any>(null);

  const [isProgramHeadDropdownOpen, setIsProgramHeadDropdownOpen] = useState(false);
  const [selectedProgramHeadId, setSelectedProgramHeadId] = useState<number | null>(null);
  const programHeadDropdownRef = useRef<any>(null);

  const selectedProgramHead = useMemo(() => {
    if (!selectedProgramHeadId) return null;
    return departmentProgramHeads.find(ph => ph.id === selectedProgramHeadId) || null;
  }, [selectedProgramHeadId, departmentProgramHeads]);

  useEffect(() => {
    setSelectedProgramHeadId(null);
    setIsProgramHeadDropdownOpen(false);
  }, [newUserDepartment]);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const handleClickOutside = (event: any) => {
      if (deptDropdownRef.current && !deptDropdownRef.current.contains(event.target)) {
        setIsDeptDropdownOpen(false);
      }
      if (programHeadDropdownRef.current && !programHeadDropdownRef.current.contains(event.target)) {
        setIsProgramHeadDropdownOpen(false);
      }
    };
    if (isDeptDropdownOpen || isProgramHeadDropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isDeptDropdownOpen, isProgramHeadDropdownOpen]);

  const getOrdinalLabel = (n: number) => {
    const num = Math.max(1, Math.floor(n || 1));
    const ends = ['th', 'st', 'nd', 'rd', 'th', 'th', 'th', 'th', 'th', 'th'];
    if (num % 100 >= 11 && num % 100 <= 13) return `${num}th Program Head`;
    return `${num}${ends[num % 10] || 'th'} Program Head`;
  };

  const getOrdinalBadgeStyle = (n: number) => {
    switch (n) {
      case 1:
        return { bg: '#EEF2FF', text: '#4338CA', border: '#C7D2FE' };
      case 2:
        return { bg: '#F0FDF4', text: '#15803D', border: '#BBF7D0' };
      case 3:
        return { bg: '#FEF3C7', text: '#B45309', border: '#FDE68A' };
      case 4:
        return { bg: '#F3E8FF', text: '#7E22CE', border: '#E9D5FF' };
      default:
        return { bg: '#F1F5F9', text: '#475569', border: '#CBD5E1' };
    }
  };

  const loadProgramHeadsForSelectedDept = async (deptId: number) => {
    if (!deptId) {
      setDepartmentProgramHeads([]);
      return;
    }
    setIsLoadingProgramHeads(true);
    try {
      const res = await programHeadsApi.byDepartment(deptId);
      const heads = res.data?.data || [];
      setDepartmentProgramHeads(heads);
    } catch (err) {
      console.error('Failed to load program heads', err);
    } finally {
      setIsLoadingProgramHeads(false);
    }
  };

  useEffect(() => {
    if (selectedDepartment?.id) {
      loadProgramHeadsForSelectedDept(selectedDepartment.id);
    } else {
      setDepartmentProgramHeads([]);
    }
  }, [selectedDepartment?.id]);

  const assignedOrderIndices = useMemo(() => {
    const list = selectedDepartment?.program_heads || departmentProgramHeads || [];
    return new Set(list.map((ph: any) => Number(ph.order_index)));
  }, [selectedDepartment?.program_heads, departmentProgramHeads]);

  const handleOpenAddProgramHead = (targetDeptParam?: any) => {
    const targetDept = targetDeptParam || selectedDepartment;
    if (!targetDept) {
      showToast('Please select a department first.', 'error');
      return;
    }
    if (targetDept.display_name !== newUserDepartment) {
      setNewUserDepartment(targetDept.display_name);
    }
    const heads = targetDept.program_heads || (targetDept.id === selectedDepartment?.id ? departmentProgramHeads : []);
    const takenOrders = new Set(heads.map((p: any) => Number(p.order_index)));
    let firstAvailable = 1;
    for (let i = 1; i <= 8; i++) {
      if (!takenOrders.has(i)) {
        firstAvailable = i;
        break;
      }
    }
    setPhFormOrderIndex(firstAvailable);
    setPhFormName('');
    setPhFormProgramName('');
    setPhFormEmail('');
    setPhFormPhone('');
    setPhFormUserId(null);
    setPhFormIsActive(true);
    setPhFormErrors({});
    setIsAddProgramHeadModalOpen(true);
  };

  const handleSaveProgramHead = async () => {
    const targetDept = selectedDepartment || departmentsList.find((d: any) => d.display_name === newUserDepartment);
    if (!targetDept) {
      showToast('No department selected.', 'error');
      return;
    }
    const errs: Record<string, string> = {};
    if (!phFormName.trim()) {
      errs.name = 'Program Head name is required.';
    }
    if (!phFormProgramName.trim()) {
      errs.program_name = 'Assigned Program / Major is required.';
    }
    if (Object.keys(errs).length > 0) {
      setPhFormErrors(errs);
      return;
    }
    if (assignedOrderIndices.has(phFormOrderIndex)) {
      showToast(`${getOrdinalLabel(phFormOrderIndex)} is already assigned in ${targetDept.display_name}.`, 'error');
      return;
    }
    setIsSubmittingProgramHead(true);
    try {
      await programHeadsApi.create({
        department_id: targetDept.id,
        name: phFormName.trim(),
        program_name: phFormProgramName.trim(),
        email: phFormEmail.trim() || null,
        phone: phFormPhone.trim() || null,
        order_index: phFormOrderIndex || 1,
        user_id: phFormUserId,
        is_active: phFormIsActive,
      });
      showToast(`${getOrdinalLabel(phFormOrderIndex)} assigned successfully!`, 'success');
      setIsAddProgramHeadModalOpen(false);
      await loadProgramHeadsForSelectedDept(targetDept.id);
    } catch (e: any) {
      const msg = e.response?.data?.message || e.message;
      showToast('Failed to save program head: ' + msg, 'error');
    } finally {
      setIsSubmittingProgramHead(false);
    }
  };

  const handleOpenEditProgramHead = (ph: ProgramHeadData) => {
    setEditingProgramHead(ph);
    setPhFormName(ph.name || '');
    setPhFormProgramName(ph.program_name || '');
    setPhFormEmail(ph.email || '');
    setPhFormPhone(ph.phone || '');
    setPhFormOrderIndex(ph.order_index || 1);
    setPhFormUserId(ph.user_id || null);
    setPhFormIsActive(ph.is_active ?? true);
    setPhFormErrors({});
    setIsEditProgramHeadModalOpen(true);
  };

  const handleUpdateProgramHead = async () => {
    if (!editingProgramHead || !selectedDepartment) return;
    const errs: Record<string, string> = {};
    if (!phFormName.trim()) {
      errs.name = 'Program Head name is required.';
    }
    if (!phFormProgramName.trim()) {
      errs.program_name = 'Assigned Program / Major is required.';
    }
    if (Object.keys(errs).length > 0) {
      setPhFormErrors(errs);
      return;
    }
    if (phFormOrderIndex !== editingProgramHead.order_index && assignedOrderIndices.has(phFormOrderIndex)) {
      showToast(`${getOrdinalLabel(phFormOrderIndex)} is already assigned to another program head.`, 'error');
      return;
    }
    setIsSubmittingProgramHead(true);
    try {
      await programHeadsApi.update(editingProgramHead.id, {
        name: phFormName.trim(),
        program_name: phFormProgramName.trim(),
        email: phFormEmail.trim() || null,
        phone: phFormPhone.trim() || null,
        order_index: phFormOrderIndex || 1,
        user_id: phFormUserId,
        is_active: phFormIsActive,
      });
      showToast('Program Head updated successfully!', 'success');
      setIsEditProgramHeadModalOpen(false);
      setEditingProgramHead(null);
      await loadProgramHeadsForSelectedDept(selectedDepartment.id);
    } catch (e: any) {
      const msg = e.response?.data?.message || e.message;
      showToast('Failed to update program head: ' + msg, 'error');
    } finally {
      setIsSubmittingProgramHead(false);
    }
  };

  const handleOpenDeleteProgramHead = (ph: ProgramHeadData) => {
    setDeletingProgramHead(ph);
    setIsDeleteProgramHeadModalOpen(true);
  };

  const handleConfirmDeleteProgramHead = async () => {
    if (!deletingProgramHead || !selectedDepartment) return;
    setIsSubmittingProgramHead(true);
    try {
      await programHeadsApi.delete(deletingProgramHead.id);
      showToast('Program Head removed.', 'success');
      if (selectedProgramHeadId === deletingProgramHead.id) {
        setSelectedProgramHeadId(null);
      }
      setIsDeleteProgramHeadModalOpen(false);
      setDeletingProgramHead(null);
      await loadProgramHeadsForSelectedDept(selectedDepartment.id);
    } catch (e: any) {
      const msg = e.response?.data?.message || e.message;
      showToast('Failed to delete program head: ' + msg, 'error');
    } finally {
      setIsSubmittingProgramHead(false);
    }
  };

  // Inline add-role/department state
  const [addingRole, setAddingRole] = useState(false);
  const [newRoleName, setNewRoleName] = useState('');
  const [addingDept, setAddingDept] = useState(false);
  const [newDeptName, setNewDeptName] = useState('');

  // Confirm delete modal state
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<any>(null);
  const [confirmDeleteUserEmail, setConfirmDeleteUserEmail] = useState('');

  // CSV Import state
  const [isCsvModalOpen, setIsCsvModalOpen] = useState(false);
  const [csvFileName, setCsvFileName] = useState('');
  const [csvParsedRows, setCsvParsedRows] = useState<any[]>([]);
  const [isImportingCsv, setIsImportingCsv] = useState(false);
  const [isDownloadingExcelTemplate, setIsDownloadingExcelTemplate] = useState(false);

  const handleDownloadExcelTemplate = async () => {
    if (isDownloadingExcelTemplate) return;
    setIsDownloadingExcelTemplate(true);
    try {
      if (Platform.OS === 'web') {
        let blob: Blob;
        let isOfflineFallback = false;

        try {
          const res = await usersApi.downloadTemplate({
            departments: (departmentsList || []).map((d: any) => ({
              name: d.name,
              display_name: d.display_name,
              role_categories: d.role_categories,
            })),
            force: true,
          });
          blob = new Blob([res.data], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          });
        } catch (networkErr: any) {
          console.warn('Backend download failed, falling back to local base64 template:', networkErr);
          isOfflineFallback = true;
          const byteCharacters = atob(JMCFI_EXCEL_TEMPLATE_BASE64);
          const byteNumbers = new Uint8Array(byteCharacters.length);
          for (let i = 0; i < byteCharacters.length; i++) {
            byteNumbers[i] = byteCharacters.charCodeAt(i);
          }
          blob = new Blob([byteNumbers], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          });
        }

        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.setAttribute('download', 'jmcfi_user_accounts_template.xlsx');
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(url), 1000);

        if (isOfflineFallback) {
          showToast('Offline template downloaded (reflects system configuration at last sync).', 'warning');
        } else {
          showToast('Live Excel template with dynamic dependent dropdowns downloaded successfully!', 'success');
        }
      } else {
        showToast('Excel template downloaded successfully!', 'success');
      }
    } catch (err: any) {
      showToast('Failed to download Excel template: ' + (err.message || 'Unknown error'), 'error');
    } finally {
      setIsDownloadingExcelTemplate(false);
    }
  };


  const parseSpreadsheetData = (data: ArrayBuffer | Uint8Array | string) => {
    let workbook: XLSX.WorkBook;
    try {
      if (typeof data === 'string') {
        workbook = XLSX.read(data, { type: 'string' });
      } else {
        const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
        workbook = XLSX.read(u8, { type: 'array' });
      }
    } catch (err: any) {
      showToast('Unable to parse spreadsheet file: ' + (err.message || 'Unknown error'), 'error');
      return;
    }

    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) {
      showToast('Spreadsheet has no sheets.', 'warning');
      return;
    }

    const worksheet = workbook.Sheets[firstSheetName];
    const rawRows: any[][] = XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: '' });

    if (!rawRows || rawRows.length === 0) {
      showToast('File is empty.', 'warning');
      return;
    }

    // Find the actual column header row:
    // Strategy 1: Look for distinct columns for first_name, last_name, and email
    let headerRowIndex = -1;
    for (let i = 0; i < rawRows.length; i++) {
      const row = rawRows[i];
      if (!Array.isArray(row) || row.length < 2) continue;

      const normCells = Array.from(row).map(c => String(c ?? '').trim().toLowerCase().replace(/[\s_-]+/g, ''));

      // Each header cell must be short (<= 30 characters) to filter out banner notes or instructions
      const firstIdx = normCells.findIndex(c => typeof c === 'string' && c.length > 0 && c.length <= 30 && (c === 'firstname' || c.includes('firstname') || c.startsWith('first')));
      const lastIdx = normCells.findIndex(c => typeof c === 'string' && c.length > 0 && c.length <= 30 && (c === 'lastname' || c.includes('lastname') || c.startsWith('last')));
      const emailIdx = normCells.findIndex(c => typeof c === 'string' && c.length > 0 && c.length <= 30 && (c === 'email' || c.includes('email')));

      if (firstIdx !== -1 && lastIdx !== -1 && emailIdx !== -1 && firstIdx !== lastIdx && firstIdx !== emailIdx && lastIdx !== emailIdx) {
        headerRowIndex = i;
        break;
      }
    }

    // Strategy 2: Fallback if first & last name are combined in a single 'name' or 'fullname' column
    if (headerRowIndex === -1) {
      for (let i = 0; i < rawRows.length; i++) {
        const row = rawRows[i];
        if (!Array.isArray(row) || row.length < 2) continue;

        const normCells = Array.from(row).map(c => String(c ?? '').trim().toLowerCase().replace(/[\s_-]+/g, ''));
        const nameIdx = normCells.findIndex(c => typeof c === 'string' && c.length > 0 && c.length <= 30 && (c === 'name' || c === 'fullname' || c.includes('fullname')));
        const emailIdx = normCells.findIndex(c => typeof c === 'string' && c.length > 0 && c.length <= 30 && (c === 'email' || c.includes('email')));

        if (nameIdx !== -1 && emailIdx !== -1 && nameIdx !== emailIdx) {
          headerRowIndex = i;
          break;
        }
      }
    }

    if (headerRowIndex === -1) {
      showToast('Invalid template format: Could not find header row with first_name, last_name, and email.', 'error');
      return;
    }

    const headers = rawRows[headerRowIndex].map((h: any) => String(h ?? '').toLowerCase().replace(/[\s_-]+/g, ''));
    const rows: any[] = [];

    for (let i = headerRowIndex + 1; i < rawRows.length; i++) {
      const values = rawRows[i];
      if (!Array.isArray(values) || values.length === 0) continue;

      // Skip instruction/guidance/legend notes
      const joined = values.map(v => String(v ?? '')).join(' ');
      if (joined.includes('Allowed System Roles') || joined.includes('Password Rule') || joined.includes('NOTE:') || joined.includes('Motto:')) {
        continue;
      }

      const rowObj: any = {};
      headers.forEach((h: string, idx: number) => {
        const val = String(values[idx] ?? '').trim();
        if (h.includes('first')) rowObj.first_name = val;
        else if (h.includes('last')) rowObj.last_name = val;
        else if (h === 'name' || h === 'fullname' || h.includes('fullname')) {
          const parts = val.split(' ');
          rowObj.first_name = parts[0] || '';
          rowObj.last_name = parts.slice(1).join(' ') || '';
        }
        else if (h.includes('email') || h.includes('user')) rowObj.email = val;
        else if (h.includes('pass')) rowObj.password = val;
        else if (h.includes('role')) rowObj.role = val;
        else if (h.includes('dept') || h.includes('department')) rowObj.department = val;
      });

      // Skip empty template rows where first_name, last_name, and email are all blank
      if (!rowObj.first_name?.trim() && !rowObj.last_name?.trim() && !rowObj.email?.trim()) {
        continue;
      }

      let email = String(rowObj.email || '').trim().toLowerCase();
      if (email && !email.includes('@')) {
        email += '@jmc.edu.ph';
      }
      rowObj.email = email.toLowerCase();

      const errors: string[] = [];
      if (!rowObj.first_name?.trim()) errors.push('Missing Firstname');
      if (!rowObj.last_name?.trim()) errors.push('Missing Lastname');
      if (!rowObj.email?.trim()) errors.push('Missing Email');
      else if (!rowObj.email.toLowerCase().endsWith('@jmc.edu.ph')) errors.push('Must end with @jmc.edu.ph');

      const rawRole = (rowObj.role || 'requestor').trim().toLowerCase();
      const roleCategory = rawRole.includes('admin')
        ? 'admin'
        : (rawRole.includes('approv') || rawRole.includes('head') || rawRole.includes('president') || rawRole.includes('qa')
            ? 'approver'
            : 'requestor');

      const allowedDeptsForThisRole = departmentsForRole(roleCategory, departmentsList);
      if (rowObj.department?.trim() && allowedDeptsForThisRole.length > 0) {
        const deptNorm = normalizeDepartmentName(rowObj.department);
        const matchesAllowed = allowedDeptsForThisRole.some((d: any) =>
          normalizeDepartmentName(d.display_name) === deptNorm || normalizeDepartmentName(d.name) === deptNorm
        );
        if (!matchesAllowed) {
          errors.push(`Invalid department "${rowObj.department}" for role "${rowObj.role || 'Requestor'}"`);
        }
      } else if (!rowObj.department?.trim()) {
        rowObj.department = allowedDeptsForThisRole[0]?.display_name || 'College of Information Technology';
      }

      rowObj.isValid = errors.length === 0;
      rowObj.errorMsg = errors.join(', ');
      rowObj.role = rowObj.role || 'requestor';
      rowObj.password = rowObj.password?.trim() || 'Jmcfi@2026';
      rows.push(rowObj);
    }

    if (rows.length === 0) {
      showToast('The uploaded template has no user data entered yet. Please fill in user rows before importing.', 'warning');
      setCsvParsedRows([]);
      return;
    }

    setCsvParsedRows(rows);
  };

  const handleSelectCsvFile = async () => {
    try {
      if (Platform.OS === 'web') {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.csv,text/csv,.xls,application/vnd.ms-excel,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        input.onchange = (e: any) => {
          const file = e.target.files?.[0];
          if (!file) return;
          setCsvFileName(file.name);
          const reader = new FileReader();
          reader.onload = (event: any) => {
            const buffer = event.target?.result as ArrayBuffer;
            if (buffer) {
              parseSpreadsheetData(buffer);
            }
          };
          reader.readAsArrayBuffer(file);
        };
        input.click();
      } else {
        const result = await DocumentPicker.getDocumentAsync({
          type: [
            'text/csv',
            'text/comma-separated-values',
            'application/vnd.ms-excel',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          ],
          copyToCacheDirectory: true,
        });
        if (!result.canceled && result.assets && result.assets[0]) {
          const file = result.assets[0];
          setCsvFileName(file.name);
          const response = await fetch(file.uri);
          const buffer = await response.arrayBuffer();
          parseSpreadsheetData(buffer);
        }
      }
    } catch (err: any) {
      showToast('Failed to read template file: ' + err.message, 'error');
    }
  };

  const handleConfirmCsvImport = async () => {
    const validRows = csvParsedRows.filter(r => r.isValid);
    if (validRows.length === 0) {
      showToast('There are no valid accounts to import.', 'warning');
      return;
    }

    setIsImportingCsv(true);
    try {
      const res = await usersApi.bulkCreate({ users: validRows });
      const newCreated = res.data?.data || [];
      const backendErrors = res.data?.errors || [];

      if (newCreated.length === 0) {
        const errorDetail = backendErrors.length > 0 ? backendErrors.join('; ') : (res.data?.message || 'No accounts could be imported.');
        showToast('Import failed: ' + errorDetail, 'error');
        return;
      }

      const updatedList = [
        ...newCreated.map((u: any) => ({
          ...u,
          role: u.roles && u.roles.length > 0 ? u.roles[0] : 'requestor',
          created_at: new Date(u.created_at || Date.now()).toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' }),
        })),
        ...users.filter(u => !newCreated.some((n: any) => n.id === u.id || n.email?.toLowerCase() === u.email?.toLowerCase())),
      ];
      setUsers(updatedList);

      if (backendErrors.length > 0) {
        showToast(`Imported ${newCreated.length} accounts. Note: ${backendErrors.join('; ')}`, 'warning');
      } else {
        const msg = res.data?.message || `Successfully imported ${newCreated.length} accounts!`;
        showToast(msg, 'success');
      }

      setIsCsvModalOpen(false);
      setCsvParsedRows([]);
      setCsvFileName('');
    } catch (e: any) {
      const errMsg = e.response?.data?.errors?.length
        ? e.response.data.errors.join('; ')
        : (e.response?.data?.message || e.message);
      showToast('Import failed: ' + errMsg, 'error');
    } finally {
      setIsImportingCsv(false);
    }
  };

  const handleAddRole = () => {
    setAddingRole(true);
    setNewRoleName('');
  };

  const handleConfirmAddRole = async () => {
    const roleName = newRoleName.trim();
    if (roleName) {
      try {
        const val = roleName.toLowerCase().replace(/\s+/g, '_');
        await rolesApi.create({ name: val, display_name: roleName });
        const newOpt = { label: roleName, value: val };
        setRolesList((prev) => [...prev, newOpt]);
        setNewUserRole(val);
      } catch (e: any) {
        showToast('Failed to add role: ' + (e.response?.data?.message || e.message), 'error');
      }
    }
    setAddingRole(false);
    setNewRoleName('');
  };

  const handleDeleteRole = async () => {
    if (rolesList.length <= 1) {
      showToast('Cannot delete the last remaining role.', 'warning');
      return;
    }
    try {
      await rolesApi.delete(newUserRole);
      const updated = rolesList.filter((r) => r.value !== newUserRole);
      setRolesList(updated);
      setNewUserRole(updated[0].value);
    } catch (e: any) {
      showToast('Failed to delete role: ' + (e.response?.data?.message || e.message), 'error');
    }
  };

  const handleAddDepartment = () => {
    if (newUserRole === 'admin') {
      showToast('Admin accounts use Information Technology Office only.', 'warning');
      return;
    }
    setAddingDept(true);
    setNewDeptName('');
  };

  const handleConfirmAddDept = async () => {
    const deptName = newDeptName.trim();
    if (deptName) {
      if (isStaticSystemDepartment({ name: deptName, display_name: deptName })) {
        showToast('This is a built-in system department and already exists.', 'warning');
        setAddingDept(false);
        setNewDeptName('');
        return;
      }

      try {
        const val = deptName.toLowerCase().replace(/\s+/g, '_');
        const categories = ['requestor', 'approver'];
        await departmentsApi.create({ name: val, display_name: deptName, role_categories: categories });
        const res = await departmentsApi.listFresh();
        const updatedDepts = res.data?.data || [];
        setDepartmentsList(updatedDepts);
        setNewUserDepartment(deptName);
        showToast(`Department added to ${newUserRole}.`, 'success');
      } catch (e: any) {
        showToast('Failed to add department: ' + (e.response?.data?.message || e.message), 'error');
      }
    }
    setAddingDept(false);
    setNewDeptName('');
  };

  const handleDeleteDepartment = async () => {
    const deptToDelete = departmentsList.find(d => d.display_name === newUserDepartment);
    if (!deptToDelete) return;
    if (deptToDelete.is_system) {
      showToast('Built-in system departments cannot be removed.', 'warning');
      return;
    }

    try {
      await departmentsApi.delete(deptToDelete.id);
      const res = await departmentsApi.listFresh();
      const fresh = res.data?.data || [];
      setDepartmentsList(fresh);
      const visible = departmentsForRole(newUserRole, fresh);
      if (visible.length > 0) {
        setNewUserDepartment(visible[0].display_name);
      } else {
        setNewUserDepartment('');
      }
      showToast('Department deleted successfully.', 'success');
    } catch (e: any) {
      const msg = e.response?.data?.message || e.message;
      showToast('Failed to delete department: ' + msg, 'error');
    }
  };

  const handleUploadDeptLogo = (deptId: number) => {
    if (deptLogosDragMoved.current) {
      return;
    }
    if (Platform.OS === 'web') {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.onchange = async (e: any) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setUploadingDeptId(deptId);
        try {
          await departmentsApi.uploadLogo(deptId, file);
          setBrokenDeptLogoIds(prev => {
            const next = new Set(prev);
            next.delete(deptId);
            return next;
          });
          const res = await departmentsApi.listFresh();
          const fresh = res.data?.data || [];
          setDepartmentsList(fresh);
          showToast('Department logo uploaded successfully.', 'success');
        } catch (e: any) {
          showToast('Failed to upload department logo.', 'error');
        } finally {
          setUploadingDeptId(null);
        }
      };
      input.click();
    }
  };

  const handleDeleteDepartmentFromSystem = async (deptId: number) => {
    if (!window.confirm('Are you sure you want to permanently delete this department?')) return;
    try {
      await departmentsApi.delete(deptId);
      const res = await departmentsApi.listFresh();
      const fresh = res.data?.data || [];
      setDepartmentsList(fresh);
      
      // Update form default if the currently selected one was deleted
      if (fresh.length > 0) {
        setNewUserDepartment(fresh[0].display_name);
      } else {
        setNewUserDepartment('');
      }
      
      showToast('Department deleted successfully.', 'success');
    } catch (e: any) {
      showToast('Failed to delete department.', 'error');
    }
  };

  const [showPassword, setShowPassword] = useState(false);
  const [userFilter, setUserFilter] = useState('');
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [editingUserRole, setEditingUserRole] = useState<string>('requestor');
  const [editingUserOriginalRole, setEditingUserOriginalRole] = useState<string>('requestor');
  const [editingUserDept, setEditingUserDept] = useState('');

  // ── Profile Modal State ──
  const [selectedUser, setSelectedUser] = useState<any>(null);
  const [profileFirstName, setProfileFirstName] = useState('');
  const [profileLastName, setProfileLastName] = useState('');
  const [profileMiddleName, setProfileMiddleName] = useState('');
  const [profileEmail, setProfileEmail] = useState('');
  const [profilePhone, setProfilePhone] = useState('');
  const [profilePosition, setProfilePosition] = useState('');
  const [profileDepartment, setProfileDepartment] = useState('');
  const [profileProgramHeadId, setProfileProgramHeadId] = useState<string>('');
  const [profileDeptPrograms, setProfileDeptPrograms] = useState<ProgramHeadData[]>([]);
  const [profileRole, setProfileRole] = useState('');
  const [profileOriginalRole, setProfileOriginalRole] = useState('');
  const [profileStatus, setProfileStatus] = useState('active');
  const [profilePassword, setProfilePassword] = useState('');
  const [profilePasswordConfirmation, setProfilePasswordConfirmation] = useState('');
  const [showProfilePassword, setShowProfilePassword] = useState(false);
  const [showProfilePasswordConfirm, setShowProfilePasswordConfirm] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileErrors, setProfileErrors] = useState<{
    firstName?: string;
    lastName?: string;
    email?: string;
    department?: string;
    passwordConfirm?: string;
  }>({});
  const profileFilteredDepts = React.useMemo(() => {
    return departmentsForRole(profileRole || 'requestor', departmentsList);
  }, [profileRole, departmentsList]);

  React.useEffect(() => {
    if (!selectedUser || !profileRole) return;
    if (profileFilteredDepts.length === 0) {
      setProfileDepartment('');
      return;
    }
    const departmentStillAllowed = profileFilteredDepts.some((dept: any) => dept.display_name === profileDepartment);
    if (!departmentStillAllowed) {
      const nextDepartment = profileFilteredDepts[0].display_name;
      setProfileDepartment(nextDepartment);
      setProfilePosition(autoPositionFor(profileRole, nextDepartment));
    }
  }, [profileRole, profileDepartment, profileFilteredDepts, selectedUser]);

  React.useEffect(() => {
    if (!selectedUser || !profileRole || !profileDepartment) return;
    setProfilePosition(autoPositionFor(profileRole, profileDepartment));
  }, [profileRole, profileDepartment, selectedUser]);

  const profileSelectedDeptObj = React.useMemo(() => {
    if (!profileDepartment) return null;
    const norm = normalizeDepartmentName(profileDepartment);
    return departmentsList.find((d: any) =>
      normalizeDepartmentName(d.display_name) === norm || normalizeDepartmentName(d.name) === norm
    ) || null;
  }, [profileDepartment, departmentsList]);

  React.useEffect(() => {
    if (!selectedUser || !profileSelectedDeptObj?.id) {
      setProfileDeptPrograms([]);
      return;
    }
    const embedded = Array.isArray(profileSelectedDeptObj.program_heads)
      ? profileSelectedDeptObj.program_heads
      : [];
    setProfileDeptPrograms(embedded);

    let cancelled = false;
    programHeadsApi.byDepartment(profileSelectedDeptObj.id).then(res => {
      if (cancelled) return;
      const heads = res.data?.data || [];
      setProfileDeptPrograms(heads);
      setProfileProgramHeadId(prev => {
        if (prev && heads.some((h: any) => String(h.id) === String(prev))) {
          return prev;
        }
        const matchByUser = heads.find((h: any) =>
          String(h.id) === String(selectedUser?.program_head_id || selectedUser?.program_head?.id || '') ||
          String(h.user_id || '') === String(selectedUser?.id || '') ||
          (selectedUser?.assigned_program && String(h.program_name || '').toLowerCase() === String(selectedUser.assigned_program).toLowerCase())
        );
        return matchByUser ? String(matchByUser.id) : '';
      });
    }).catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [selectedUser?.id, profileSelectedDeptObj?.id]);

  // ── Profile Photo State ──
  const [profilePhotoUrl, setProfilePhotoUrl] = useState<string | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [profilePhotoLoadFailed, setProfilePhotoLoadFailed] = useState(false);
  const [brokenUserPhotoIds, setBrokenUserPhotoIds] = useState<Set<string>>(new Set());
  const [cropperModalVisible, setCropperModalVisible] = useState(false);
  const [cropImageUri, setCropImageUri] = useState<string | null>(null);

  useEffect(() => {
    if (activeTab === 'account-settings') {
      const resolved = resolveImageUrl(user?.photo_url);
      setProfilePhotoUrl(resolved);
      setProfilePhotoLoadFailed(false);
    }
  }, [activeTab, user?.photo_url]);

  const handleUploadProfilePhoto = () => {
    if (Platform.OS === 'web') {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.onchange = (e: any) => {
        const file = e.target.files?.[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = (event) => {
          if (event.target?.result) {
            setCropImageUri(event.target.result as string);
            setCropperModalVisible(true);
          }
        };
        reader.readAsDataURL(file);
      };
      input.click();
    }
  };

  const handleSaveCroppedPhoto = async (croppedFile: File, previewUrl: string) => {
    setProfilePhotoUrl(previewUrl);
    setProfilePhotoLoadFailed(false);
    setUploadingPhoto(true);
    try {
      const res = await authApi.uploadPhoto(croppedFile);
      const updatedUser = res.data?.user;
      const rawPhotoUrl = res.data?.photo_url || updatedUser?.photo_url || null;
      const nextPhotoUrl = resolveImageUrl(rawPhotoUrl) || previewUrl;
      setProfilePhotoUrl(nextPhotoUrl);
      setProfilePhotoLoadFailed(false);
      if (user) {
        await setUser({
          ...user,
          ...(updatedUser || {}),
          role: updatedUser?.roles && updatedUser.roles.length > 0 ? updatedUser.roles[0] : (updatedUser?.role || user.role),
          photo_url: rawPhotoUrl || nextPhotoUrl || undefined,
        });
      }
      setUsers(currentUsers => currentUsers.map(u => String(u.id) === String(user?.id) ? { ...u, photo_url: nextPhotoUrl } : u));
      showToast('Photo updated!', 'success');
    } catch (e: any) {
      showToast('Upload failed.', 'error');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleRemoveProfilePhoto = async () => {
    setUploadingPhoto(true);
    try {
      await authApi.removePhoto();
      setProfilePhotoUrl(null);
      setProfilePhotoLoadFailed(false);
      if (user) {
        await setUser({ ...user, photo_url: undefined });
      }
      setUsers(currentUsers => currentUsers.map(u => String(u.id) === String(user?.id) ? { ...u, photo_url: null } : u));
      showToast('Photo removed.', 'success');
    } catch (e: any) {
      showToast('Remove failed.', 'error');
    } finally {
      setUploadingPhoto(false);
    }
  };

  // ── Account Settings State ──
  const [acctFullName, setAcctFullName] = useState('');
  const [acctCurrentPw, setAcctCurrentPw] = useState('');
  const [acctNewPw, setAcctNewPw] = useState('');
  const [acctConfirmPw, setAcctConfirmPw] = useState('');
  const [savingAcctDetails, setSavingAcctDetails] = useState(false);
  const [savingAcctPw, setSavingAcctPw] = useState(false);

  useEffect(() => {
    if (user && activeTab === 'account-settings') {
      setAcctFullName(`${user.first_name || ''} ${user.last_name || ''}`.trim());
    }
  }, [user, activeTab]);

  const handleSaveAcctDetails = async () => {
    if (!acctFullName.trim()) {
      showToast('Please fill the Full Name.', 'warning');
      return;
    }
    const parts = acctFullName.trim().split(' ');
    const first_name = parts[0] || '';
    const last_name = parts.slice(1).join(' ') || '';
    setSavingAcctDetails(true);
    try {
      await authApi.updateProfile({ first_name, last_name });
      if (user) {
        await setUser({
          ...user,
          first_name: first_name || last_name,
          last_name: last_name,
          name: `${first_name || last_name} ${last_name}`.trim()
        });
      }
      showToast('Profile updated!', 'success');
    } catch (e: any) {
      showToast('Failed: ' + (e.response?.data?.message || e.message), 'error');
    } finally {
      setSavingAcctDetails(false);
    }
  };

  const handleChangeAcctPassword = async () => {
    if (!acctCurrentPw?.trim()) { showToast('Please fill the Current Password.', 'warning'); return; }
    if (!acctNewPw?.trim()) { showToast('Please fill the New Password.', 'warning'); return; }
    if (!acctConfirmPw?.trim()) { showToast('Please fill the Confirm Password.', 'warning'); return; }
    if (acctNewPw !== acctConfirmPw) { showToast('Passwords do not match.', 'warning'); return; }
    setSavingAcctPw(true);
    try {
      await authApi.changePassword(acctCurrentPw, acctNewPw, acctConfirmPw);
      showToast('Password changed!', 'success');
      setAcctCurrentPw(''); setAcctNewPw(''); setAcctConfirmPw('');
    } catch (e: any) {
      showToast('Failed: ' + (e.response?.data?.message || e.message), 'error');
    } finally {
      setSavingAcctPw(false);
    }
  };

  // ── Custom Toast State ── (Now uses Global Alert)
  const showToast = (message: string, type: 'success' | 'error' | 'warning' = 'success') => {
    Alert.alert(type.charAt(0).toUpperCase() + type.slice(1), message);
  };

  const [currentPage, setCurrentPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState('all');
  const [isStatusDropdownOpen, setIsStatusDropdownOpen] = useState(false);

  // Requests Table Filters
  const [requestsSearch, setRequestsSearch] = useState('');
  const [requestsStatus, setRequestsStatus] = useState('All Status');
  const [isRequestsStatusDropdownOpen, setIsRequestsStatusDropdownOpen] = useState(false);
  const [requestsDept, setRequestsDept] = useState('All Departments');
  const [isRequestsDeptDropdownOpen, setIsRequestsDeptDropdownOpen] = useState(false);
  const [requestsDate, setRequestsDate] = useState<'All Time' | 'Today' | 'Yesterday' | 'Last 7 Days' | 'Last 30 Days' | 'Custom Range'>('All Time');
  const [isRequestsDateDropdownOpen, setIsRequestsDateDropdownOpen] = useState(false);
  const [requestsCustomStartDate, setRequestsCustomStartDate] = useState('');
  const [requestsCustomEndDate, setRequestsCustomEndDate] = useState('');
  const [requestsSortOrder, setRequestsSortOrder] = useState<'desc' | 'asc'>('desc');


  const [allMockPosts, setAllMockPosts] = useState<any[]>([]);
  const [mockTablePosts, setMockTablePosts] = useState<any[]>([]);
  const [postsPage, setPostsPage] = useState(1);
  const [postsPerPage, setPostsPerPage] = useState(10);
  const [previewPost, setPreviewPost] = useState<any>(null);
  const [fullScreenImage, setFullScreenImage] = useState<string | null>(null);
  const [previewPlatformTab, setPreviewPlatformTab] = useState<'facebook' | 'instagram' | 'wordpress'>('facebook');
  const [previewImgSize, setPreviewImgSize] = useState<{ width: number; height: number } | null>(null);

  // Fetch image dimensions when preview opens (Facebook-style dynamic sizing)
  useEffect(() => {
    if (previewPost?.image) {
      setPreviewImgSize(null);
      Image.getSize(
        previewPost.image,
        (w, h) => setPreviewImgSize({ width: w, height: h }),
        () => setPreviewImgSize(null) // fallback on error
      );
    } else {
      setPreviewImgSize(null);
    }
  }, [previewPost?.image]);

  // ── Token Management State ──
  const initialTokensCache = getInitialTokensCache();
  const [tokenFields, setTokenFields] = useState(() => ({
    facebook_page_id: initialTokensCache?.tokens?.facebook_page_id || '',
    facebook_access_token: initialTokensCache?.tokens?.facebook_access_token || '',
    instagram_business_account_id: initialTokensCache?.tokens?.instagram_business_account_id || '',
    instagram_access_token: initialTokensCache?.tokens?.instagram_access_token || '',
    wordpress_url: initialTokensCache?.tokens?.wordpress_url || '',
    wordpress_username: initialTokensCache?.tokens?.wordpress_username || '',
    wordpress_app_password: initialTokensCache?.tokens?.wordpress_app_password || '',
  }));
  const [savedTokenFields, setSavedTokenFields] = useState<Record<string, string>>(() => initialTokensCache?.tokens || {});
  const [verifiedConnections, setVerifiedConnections] = useState<Record<string, boolean>>(() => initialTokensCache?.connections || {});
  const [tokenLastUpdated, setTokenLastUpdated] = useState(() => initialTokensCache?.last_updated || '');
  const [savingTokens, setSavingTokens] = useState(false);
  const [savingTokenPlatform, setSavingTokenPlatform] = useState<'all' | 'meta' | 'facebook' | 'instagram' | 'wordpress' | null>(null);
  const [validatingTokens, setValidatingTokens] = useState(false);
  const [showTokenField, setShowTokenField] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (activeTab !== 'tokens') return;
    tokenSettingsApi.get()
      .then(res => {
        const t = res.data?.tokens || {};
        const conns = res.data?.connections || {};
        const updated = res.data?.last_updated || 'Never';
        setSavedTokenFields(t);
        setVerifiedConnections(conns);
        setTokenFields(prev => ({
          ...prev,
          facebook_page_id: t.facebook_page_id || '',
          facebook_access_token: t.facebook_access_token || '',
          instagram_business_account_id: t.instagram_business_account_id || '',
          instagram_access_token: t.instagram_access_token || '',
          wordpress_url: t.wordpress_url || '',
          wordpress_username: t.wordpress_username || '',
          wordpress_app_password: t.wordpress_app_password || '',
        }));
        setTokenLastUpdated(updated);
        saveTokensToCache(t, conns, updated);
      })
      .catch(() => { });
  }, [activeTab]);

  const handleSaveTokens = async () => {
    setSavingTokens(true);
    setSavingTokenPlatform('all');
    try {
      const res = await tokenSettingsApi.update(tokenFields);
      const conns = res.data?.connections || {};
      const updated = res.data?.last_updated || new Date().toLocaleString();
      setSavedTokenFields({ ...tokenFields });
      setVerifiedConnections(conns);
      showToast('Tokens saved successfully!', 'success');
      setTokenLastUpdated(updated);
      saveTokensToCache(tokenFields, conns, updated);
    } catch (e: any) {
      showToast('Failed to save tokens: ' + (e.response?.data?.message || e.message), 'error');
    } finally {
      setSavingTokens(false);
      setSavingTokenPlatform(null);
    }
  };

  const handleSavePlatformTokens = async (platform: 'facebook' | 'instagram' | 'wordpress') => {
    const platformFields: Record<string, string[]> = {
      facebook: ['facebook_page_id', 'facebook_access_token'],
      instagram: ['instagram_business_account_id', 'instagram_access_token'],
      wordpress: ['wordpress_url', 'wordpress_username', 'wordpress_app_password'],
    };
    const keys = platformFields[platform];
    const payload: Record<string, string> = {};
    keys.forEach(k => { payload[k] = String((tokenFields as any)[k] || '').trim(); });

    if (platform === 'instagram' && !payload.instagram_access_token && tokenFields.facebook_access_token) {
      payload.instagram_access_token = tokenFields.facebook_access_token.trim();
      setTokenFields(prev => ({ ...prev, instagram_access_token: payload.instagram_access_token }));
    }

    setSavingTokens(true);
    setSavingTokenPlatform(platform);
    try {
      const res = await tokenSettingsApi.update(payload);
      const newSaved = { ...savedTokenFields, ...payload };
      const conns = res.data?.connections || {};
      const updated = res.data?.last_updated || new Date().toLocaleString();
      setSavedTokenFields(newSaved);
      setVerifiedConnections(conns);
      showToast(`${platform.charAt(0).toUpperCase() + platform.slice(1)} tokens saved!`, 'success');
      setTokenLastUpdated(updated);
      saveTokensToCache(newSaved, conns, updated);
    } catch (e: any) {
      setVerifiedConnections(prev => ({ ...prev, [platform]: false }));
      showToast('Failed to save: ' + (e.response?.data?.message || e.message), 'error');
    } finally {
      setSavingTokens(false);
      setSavingTokenPlatform(null);
    }
  };

  const handleClearPlatformTokens = async (platform: 'facebook' | 'instagram' | 'wordpress') => {
    const platformFields: Record<string, string[]> = {
      facebook: ['facebook_page_id', 'facebook_access_token'],
      instagram: ['instagram_business_account_id', 'instagram_access_token'],
      wordpress: ['wordpress_url', 'wordpress_username', 'wordpress_app_password'],
    };
    const keys = platformFields[platform];
    const payload: Record<string, string> = {};
    keys.forEach(k => { payload[k] = ''; });

    setTokenFields(prev => {
      const next = { ...prev };
      keys.forEach(k => { (next as any)[k] = ''; });
      return next;
    });

    setSavingTokens(true);
    setSavingTokenPlatform(platform);
    try {
      const res = await tokenSettingsApi.update(payload);
      const newSaved = { ...savedTokenFields, ...payload };
      const conns = res.data?.connections || {};
      const updated = res.data?.last_updated || new Date().toLocaleString();
      setSavedTokenFields(newSaved);
      setVerifiedConnections(conns);
      showToast(`${platform.charAt(0).toUpperCase() + platform.slice(1)} tokens cleared!`, 'success');
      setTokenLastUpdated(updated);
      saveTokensToCache(newSaved, conns, updated);
    } catch (e: any) {
      showToast('Failed to clear: ' + (e.response?.data?.message || e.message), 'error');
    } finally {
      setSavingTokens(false);
      setSavingTokenPlatform(null);
    }
  };

  const toggleTokenVisibility = (key: string) => {
    setShowTokenField(prev => ({ ...prev, [key]: !prev[key] }));
  };

  // ── Email Settings State ──
  const [emailFields, setEmailFields] = useState({
    mail_mailer: 'smtp', // Hardcoded to real SMTP
    mail_host: 'smtp.gmail.com',
    mail_port: '587',
    mail_username: '',
    mail_password: '',
    mail_encryption: 'tls',
    mail_from_address: '',
    mail_from_name: 'JMCFI PostFlow',
    email_template_header_title: 'Jose Maria College Foundation, Inc.',
    email_template_header_subtitle: 'Assured • Consistent • Quality Education',
    email_template_brand_color: '#2E0854',
    email_template_status_badge: 'PUBLISHED — SOCIAL MEDIA',
    email_template_greeting: 'Hello System,',
    email_template_body_message: 'The following post has been successfully published to the target institutional platforms.',
    email_template_button_text: 'View in Dashboard',
    email_template_footer_text: '© 2026 Jose Maria College Foundation, Inc. All rights reserved.',
    email_template_logo_url: '',
    email_template_banner_url: '',
    email_template_banner_mode: 'overlay',
    email_template_content_image_url: '',
    email_template_details_json: JSON.stringify(DEFAULT_EMAIL_TEMPLATE_ROWS),
  });
  const [emailPasswordSet, setEmailPasswordSet] = useState(false);
  const [savingEmail, setSavingEmail] = useState(false);
  const [testingEmail, setTestingEmail] = useState(false);
  const [showEmailPassword, setShowEmailPassword] = useState(false);
  const [isTemplateModalOpen, setIsTemplateModalOpen] = useState(false);
  const [templateScenario, setTemplateScenario] = useState<EmailScenarioKey>('published');

  useEffect(() => {
    (emailSettingsApi as any).get()
      .then((res: any) => {
        const s = res.data.settings || {};
        setEmailFields(prev => ({
          ...prev,
          mail_mailer: 'smtp', // Always smtp
          mail_host: s.mail_host || 'smtp.gmail.com',
          mail_port: s.mail_port || '587',
          mail_username: s.mail_username || '',
          mail_encryption: s.mail_encryption || 'tls',
          mail_from_address: s.mail_from_address || '',
          mail_from_name: s.mail_from_name || 'JMCFI PostFlow',
          email_template_header_title: s.email_template_header_title || 'Jose Maria College Foundation, Inc.',
          email_template_header_subtitle: s.email_template_header_subtitle || 'Assured • Consistent • Quality Education',
          email_template_brand_color: s.email_template_brand_color || '#2E0854',
          email_template_status_badge: s.email_template_status_badge || 'PUBLISHED — SOCIAL MEDIA',
          email_template_greeting: s.email_template_greeting || 'Hello System,',
          email_template_body_message: s.email_template_body_message || 'The following post has been successfully published to the target institutional platforms.',
          email_template_button_text: s.email_template_button_text || 'View in Dashboard',
          email_template_footer_text: s.email_template_footer_text || '© 2026 Jose Maria College Foundation, Inc. All rights reserved.',
          email_template_logo_url: resolvePublicAssetUrl(s.email_template_logo_url) || s.email_template_logo_url || '',
          email_template_banner_url: resolvePublicAssetUrl(s.email_template_banner_url) || s.email_template_banner_url || '',
          email_template_banner_mode: s.email_template_banner_mode || 'overlay',
          email_template_content_image_url: resolvePublicAssetUrl(s.email_template_content_image_url) || s.email_template_content_image_url || '',
          email_template_details_json: s.email_template_details_json || JSON.stringify(DEFAULT_EMAIL_TEMPLATE_ROWS),
        }));
        setEmailPasswordSet(!!s.mail_password_set);
      })
      .catch(() => { });
  }, [activeTab]);

  const parsedTemplateRows: { label: string; value: string }[] = useMemo(() => {
    try {
      const raw = emailFields.email_template_details_json;
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr) && arr.length > 0) {
          return arr.map((item: any) => {
            const label = String(item?.label ?? '');
            let val = String(item?.value ?? '');
            if (val.includes('AAAA') || val.includes('aaaa')) {
              val = 'Annual Student Orientation 2026';
            }
            return { label, value: val };
          });
        }
      }
    } catch (_) {}
    return DEFAULT_EMAIL_TEMPLATE_ROWS;
  }, [emailFields.email_template_details_json]);

  const updateTemplateRows = (nextRows: { label: string; value: string }[]) => {
    setEmailFields(prev => ({
      ...prev,
      email_template_details_json: JSON.stringify(nextRows),
    }));
  };

  const handleApplyScenarioPreset = (scenarioKey: EmailScenarioKey) => {
    const preset = EMAIL_SCENARIO_PRESETS[scenarioKey];
    setTemplateScenario(scenarioKey);
    setEmailFields(prev => ({
      ...prev,
      email_template_status_badge: preset.badge,
      email_template_greeting: preset.greeting,
      email_template_body_message: preset.body,
      email_template_button_text: preset.button,
      email_template_details_json: JSON.stringify(preset.rows),
    }));
  };

  const handleSaveEmailSettings = async () => {
    setSavingEmail(true);
    try {
      await (emailSettingsApi as any).update(emailFields);
      showToast('Email settings saved successfully!', 'success');
      if (emailFields.mail_password) {
        setEmailPasswordSet(true);
        setEmailFields(prev => ({ ...prev, mail_password: '' }));
      }
    } catch (e: any) {
      showToast('Failed to save: ' + (e.response?.data?.message || e.message), 'error');
    } finally {
      setSavingEmail(false);
    }
  };

  const [uploadingEmailImageType, setUploadingEmailImageType] = useState<'logo' | 'banner' | 'content' | null>(null);

  const emailImageFieldForType = (type: 'logo' | 'banner' | 'content') =>
    type === 'banner'
      ? 'email_template_banner_url'
      : type === 'content'
      ? 'email_template_content_image_url'
      : 'email_template_logo_url';

  const handleUploadEmailImage = (type: 'logo' | 'banner' | 'content') => {
    const fieldKey = emailImageFieldForType(type);
    const labelMap = { logo: 'Header logo', banner: 'Header banner picture', content: 'Email picture' };
    if (Platform.OS === 'web') {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/png,image/jpeg,image/jpg,image/webp,image/svg+xml,image/gif';
      input.onchange = async (e: any) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const previousVal = (emailFields as any)[fieldKey] || '';
        let tempObjectUrl = '';
        try {
          tempObjectUrl = URL.createObjectURL(file);
          setEmailFields(prev => ({ ...prev, [fieldKey]: tempObjectUrl }));
        } catch (_) {}

        setUploadingEmailImageType(type);
        try {
          const res = await (emailSettingsApi as any).uploadLogo(file, type);
          const rawUrl = res.data?.url || res.data?.logo_url || '';
          const resolvedUrl = resolvePublicAssetUrl(rawUrl) || rawUrl;
          setEmailFields(prev => ({ ...prev, [fieldKey]: resolvedUrl }));
          showToast(`${labelMap[type]} uploaded successfully!`, 'success');
        } catch (err: any) {
          setEmailFields(prev => ({ ...prev, [fieldKey]: previousVal }));
          showToast(`Failed to upload ${labelMap[type].toLowerCase()}: ` + (err.response?.data?.message || err.message), 'error');
        } finally {
          if (tempObjectUrl) {
            try { URL.revokeObjectURL(tempObjectUrl); } catch (_) {}
          }
          setUploadingEmailImageType(null);
        }
      };
      input.click();
    } else {
      showToast('Picture upload is available on web browsers.', 'warning');
    }
  };

  const handleRemoveEmailImage = async (type: 'logo' | 'banner' | 'content') => {
    const fieldKey = emailImageFieldForType(type);
    const labelMap = { logo: 'Header logo', banner: 'Header banner picture', content: 'Email picture' };
    setUploadingEmailImageType(type);
    try {
      await (emailSettingsApi as any).removeLogo(type);
      setEmailFields(prev => ({ ...prev, [fieldKey]: '' }));
      showToast(`${labelMap[type]} removed.`, 'success');
    } catch (err: any) {
      showToast(`Failed to remove ${labelMap[type].toLowerCase()}: ` + (err.response?.data?.message || err.message), 'error');
    } finally {
      setUploadingEmailImageType(null);
    }
  };

  const handleTestEmail = async () => {
    const activeFrom = emailFields.mail_from_address || emailFields.mail_username;
    if (!activeFrom) {
      showToast('Please enter your From Email Address.', 'warning');
      return;
    }
    setTestingEmail(true);
    try {
      const payload = {
        ...emailFields,
        mail_username: emailFields.mail_username || activeFrom,
        mail_from_address: activeFrom,
      };
      const res = await (emailSettingsApi as any).test(payload);
      showToast(res.data.message || 'Test email sent successfully!', 'success');
    } catch (e: any) {
      const errMsg = e.response?.data?.message || e.message || 'Failed to send test email.';
      showToast(errMsg, 'error');
    } finally {
      setTestingEmail(false);
    }
  };

  // ── Department Logo State (used to show a dept logo next to a user's avatar) ──
  const [deptLogos, setDeptLogos] = useState<Record<number, string>>({});
  const [brokenDeptLogoIds, setBrokenDeptLogoIds] = useState<Set<number>>(new Set());

  useEffect(() => {
    const logos: Record<number, string> = {};
    (departmentsList as any[]).forEach((d: any) => {
      if (d.logo_path) {
        const resolvedUrl = resolvePublicAssetUrl(d.logo_url || `/storage/${d.logo_path}`);
        if (resolvedUrl) {
          logos[d.id] = resolvedUrl;
        }
      }
    });
    setDeptLogos(logos);
  }, [departmentsList]);

  // Direct lookup helper — use deptLogos first, fallback to departmentsList
  const getDeptLogo = (deptId: number) => {
    if (brokenDeptLogoIds.has(deptId)) return null;
    if (deptLogos[deptId]) return deptLogos[deptId];
    const d = departmentsList.find((x: any) => x.id === deptId);
    return resolvePublicAssetUrl(d?.logo_url || (d?.logo_path ? `/storage/${d.logo_path}` : null));
  };

  const handlePublish = async (id: string | number) => {
    setPublishingPostId(id);
    try {
      const res = await publishingApi.publish(Number(id));
      const hasWarnings = res.data?.data?.errors && Object.keys(res.data.data.errors).length > 0;
      showToast(res.data?.message || 'Post published successfully!', hasWarnings ? 'warning' : 'success');
      setPreviewPost(null);
      await refetchInitData();
      loadPostsData();
    } catch (error: any) {
      showToast('Failed to publish: ' + (error.response?.data?.message || error.message), 'error');
    } finally {
      setPublishingPostId(null);
    }
  };

  const [bypassingPostId, setBypassingPostId] = useState<string | number | null>(null);

  const handleBypassPublish = async (id: string | number) => {
    setBypassingPostId(id);
    try {
      const res = await publishingApi.publish(Number(id), { bypass_approvals: true });
      const hasWarnings = res.data?.data?.errors && Object.keys(res.data.data.errors).length > 0;
      showToast(res.data?.message || 'Approvals bypassed and post published successfully!', hasWarnings ? 'warning' : 'success');
      setPreviewPost(null);
      await refetchInitData();
      loadPostsData();
    } catch (error: any) {
      showToast('Bypass & Post failed: ' + (error.response?.data?.message || error.message), 'error');
    } finally {
      setBypassingPostId(null);
    }
  };

  const handleBypassApprove = async (id: string | number) => {
    setBypassingPostId(id);
    try {
      const res = await postsApi.adminBypassApprove(Number(id));
      showToast(res.data?.message || 'Approvals bypassed successfully! Post is now Approved.', 'success');
      setPreviewPost(null);
      await refetchInitData();
      loadPostsData();
    } catch (error: any) {
      showToast('Bypass failed: ' + (error.response?.data?.message || error.message), 'error');
    } finally {
      setBypassingPostId(null);
    }
  };

  const handleSetFeaturedMedia = async (postId: number, mediaId: number) => {
    try {
      if (previewPost && previewPost.rawPost && previewPost.rawPost.media) {
        const updatedMedia = previewPost.rawPost.media.map((m: any) => ({
          ...m,
          is_featured: m.id === mediaId,
        }));
        const featuredObj = updatedMedia.find((m: any) => m.is_featured);
        setPreviewPost((prev: any) => prev ? ({
          ...prev,
          image: featuredObj?.url || prev.image,
          rawPost: {
            ...prev.rawPost,
            media: updatedMedia,
          },
        }) : prev);
      }
      await postsApi.setFeaturedMedia(postId, mediaId);
      showToast('Website featured image updated!', 'success');
      loadPostsData();
    } catch (e: any) {
      showToast('Failed to update featured image: ' + (e.response?.data?.message || e.message), 'error');
    }
  };

  const handleUseFacebookTokenForInstagram = () => {
    setTokenFields(prev => ({
      ...prev,
      instagram_access_token: prev.facebook_access_token,
    }));
    showToast('Instagram will use the saved Facebook Page token.', 'success');
  };

  const describeMetaValidation = (checks: any) => {
    const messages: string[] = [];
    if (checks?.facebook?.valid) {
      messages.push(`Facebook Page: ${checks.facebook.name || checks.facebook.id}`);
    } else if (checks?.facebook?.error) {
      messages.push(`Facebook: ${checks.facebook.error}`);
    } else if (checks?.facebook?.missing_permissions?.length) {
      messages.push(`Facebook missing: ${checks.facebook.missing_permissions.join(', ')}`);
    }

    if (checks?.instagram?.valid) {
      messages.push(`Instagram: @${checks.instagram.username || checks.instagram.id}`);
    } else if (checks?.instagram?.error) {
      messages.push(`Instagram: ${checks.instagram.error}`);
    } else if (checks?.instagram?.missing_permissions?.length) {
      messages.push(`Instagram missing: ${checks.instagram.missing_permissions.join(', ')}`);
    }

    return messages.join('\n');
  };

  const handleSaveAndValidatePublishingSetup = async () => {
    const payload = {
      facebook_page_id: tokenFields.facebook_page_id.trim(),
      facebook_access_token: tokenFields.facebook_access_token.trim(),
      instagram_business_account_id: tokenFields.instagram_business_account_id.trim(),
      instagram_access_token: String(tokenFields.instagram_access_token || tokenFields.facebook_access_token || '').trim(),
    };

    if (!payload.facebook_page_id || !payload.facebook_access_token) {
      showToast('Enter the Facebook Page ID and Page Access Token first.', 'warning');
      return;
    }

    setSavingTokens(true);
    setSavingTokenPlatform('meta');
    setValidatingTokens(true);
    try {
      const saveRes = await tokenSettingsApi.update(payload);
      let activePayload: Record<string, string> = payload;
      let activeConnections = saveRes.data.connections || {};
      setSavedTokenFields(prev => ({ ...prev, ...payload }));
      setVerifiedConnections(activeConnections);
      const validationRes = await tokenSettingsApi.validate(payload);
      const derived = validationRes.data?.derived || {};

      if (
        derived.facebook_page_id ||
        derived.facebook_access_token ||
        (derived.instagram_business_account_id && derived.instagram_business_account_id !== payload.instagram_business_account_id)
      ) {
        const updatedPayload = {
          ...payload,
          facebook_page_id: derived.facebook_page_id || payload.facebook_page_id,
          facebook_access_token: derived.facebook_access_token || payload.facebook_access_token,
          instagram_business_account_id: derived.instagram_business_account_id || payload.instagram_business_account_id,
          instagram_access_token: derived.facebook_access_token && (!payload.instagram_access_token || payload.instagram_access_token === payload.facebook_access_token)
            ? derived.facebook_access_token
            : payload.instagram_access_token,
        };
        activePayload = updatedPayload;
        const updatedRes = await tokenSettingsApi.update(updatedPayload);
        activeConnections = updatedRes.data.connections || {};
        setVerifiedConnections(activeConnections);
        setSavedTokenFields(prev => ({ ...prev, ...updatedPayload }));
        setTokenFields(prev => ({ ...prev, ...updatedPayload }));
      } else {
        setTokenFields(prev => ({ ...prev, ...payload }));
      }

      const updatedTime = saveRes.data.last_updated || new Date().toLocaleString();
      setTokenLastUpdated(updatedTime);
      saveTokensToCache({ ...savedTokenFields, ...activePayload }, activeConnections, updatedTime);
      const detail = describeMetaValidation(validationRes.data?.checks);
      showToast(
        validationRes.data?.valid
          ? `Publishing setup saved and validated.\n${detail}`
          : `Publishing setup saved, but Meta validation needs attention.\n${detail}`,
        validationRes.data?.valid ? 'success' : 'warning'
      );
    } catch (e: any) {
      showToast('Failed to save or validate publishing setup: ' + (e.response?.data?.message || e.message), 'error');
    } finally {
      setSavingTokens(false);
      setSavingTokenPlatform(null);
      setValidatingTokens(false);
    }
  };

  const loadPostsData = async () => {
    try {
      const res = await postsApi.list({ per_page: 1000 });
      processPostsData(res.data.data);
    } catch (err) {
      console.error(err);
    }
  };

  const platforms = [
    { name: 'Facebook', percentage: 65, barColor: Colors.primary },
    { name: 'Instagram', percentage: 15, barColor: '#B45309' },
    { name: 'Twitter/X', percentage: 10, barColor: Colors.textSecondary },
    { name: 'Website', percentage: 10, barColor: '#3B82F6' },
  ];

  // Analytics Period Filter State
  const [isAnalyticsPeriodOpen, setIsAnalyticsPeriodOpen] = useState(false);
  const [analyticsCustomStartDate, setAnalyticsCustomStartDate] = useState('');
  const [analyticsCustomEndDate, setAnalyticsCustomEndDate] = useState('');
  const [isAllDepartmentsModalOpen, setIsAllDepartmentsModalOpen] = useState(false);
  const [allDepartmentsSearchQuery, setAllDepartmentsSearchQuery] = useState('');

  const handleSelectAnalyticsPeriod = (periodValue: string) => {
    setAnalyticsPeriod(periodValue);
    if (periodValue !== 'custom') {
      setIsAnalyticsPeriodOpen(false);
      dashboardApi.getAnalyticsOverview({ period: periodValue }).then((res) => {
        if (res.data?.data) {
          setAnalyticsOverview(res.data.data);
          setOverviewLoaded(true);
        }
      }).catch(() => {});
    }
  };

  const handleApplyCustomAnalyticsRange = () => {
    if (!analyticsCustomStartDate && !analyticsCustomEndDate) {
      showToast('Please select at least a start or end date.', 'warning');
      return;
    }
    setIsAnalyticsPeriodOpen(false);
    dashboardApi.getAnalyticsOverview({
      period: 'custom',
      start_date: analyticsCustomStartDate || undefined,
      end_date: analyticsCustomEndDate || undefined,
    }).then((res) => {
      if (res.data?.data) {
        setAnalyticsOverview(res.data.data);
        setOverviewLoaded(true);
      }
    }).catch(() => {});
  };

  // Audit Logs State & Mock Data
  const [auditSearchQuery, setAuditSearchQuery] = useState('');
  const [auditEventTypeFilter, setAuditEventTypeFilter] = useState('ALL');
  const [selectedAuditLog, setSelectedAuditLog] = useState<any | null>(null);
  const [auditDateFilter, setAuditDateFilter] = useState<'All Time' | 'Today' | 'Yesterday' | 'Last 7 Days' | 'Last 30 Days' | 'This Month' | 'Custom Range'>('All Time');
  const [isAuditDateDropdownOpen, setIsAuditDateDropdownOpen] = useState(false);
  const [auditCustomStartDate, setAuditCustomStartDate] = useState('');
  const [auditCustomEndDate, setAuditCustomEndDate] = useState('');
  const [tempAuditStartDate, setTempAuditStartDate] = useState('');
  const [tempAuditEndDate, setTempAuditEndDate] = useState('');



  const handleExportAuditLogs = async (logs: any[]) => {
    if (logs.length === 0) {
      showToast('No activity records to export.', 'warning');
      return;
    }

    const escapeCsv = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const rows = [
      ['Timestamp', 'User', 'Email', 'Action', 'Severity', 'Details', 'IP Address', 'Device'],
      ...logs.map((log) => [
        log.timestamp,
        log.userName,
        log.userEmail,
        log.eventType,
        log.severity,
        log.description,
        log.ipAddress,
        log.device,
      ]),
    ];
    const csv = rows.map((row) => row.map(escapeCsv).join(',')).join('\n');
    const filename = `postflow-activity-logs-${new Date().toISOString().slice(0, 10)}.csv`;

    const success = await triggerCsvDownload(filename, csv);
    if (success) {
      showToast('Activity logs exported successfully.', 'success');
    } else {
      showToast('Failed to export activity logs.', 'error');
    }
  };

  const handleExportAnalyticsOverview = async () => {
    const rows = [
      ['Metric', 'Value'],
      ['Total Submissions', analyticsOverview?.totalVolume || '0'],
      ['Compliance Rate', analyticsOverview?.complianceRate || '0%'],
      ['Pending Reviews', analyticsOverview?.pendingApproval || '0'],
      ['Active Requestors', analyticsOverview?.activeUsers || '0'],
      ['Content Published', analyticsOverview?.contentPublished || '0'],
      [],
      ['Month', 'Submissions'],
      ...((analyticsOverview?.monthsData || []) as any[]).map((item: any) => [item.month, item.posts]),
      [],
      ['Department', 'Submissions', 'Share'],
      ...((analyticsOverview?.departmentBreakdown || []) as any[])
        .filter((dept: any) => !isStaticSystemDepartment({ name: dept.name, display_name: dept.name }))
        .map((dept: any) => [dept.name, dept.count, `${dept.percentage}%`]),
      [],
      ['Platform', 'Targeted Posts'],
      ...((analyticsOverview?.platformStats || []) as any[]).map((platform: any) => [platform.name, platform.posts]),
    ];

    const escapeCsv = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const csv = rows.map((row) => row.map(escapeCsv).join(',')).join('\n');
    const filename = analyticsPeriod === 'custom' && (analyticsCustomStartDate || analyticsCustomEndDate)
      ? `postflow-analytics-${analyticsCustomStartDate || 'start'}_to_${analyticsCustomEndDate || 'end'}.csv`
      : `postflow-analytics-${analyticsPeriod}-${new Date().toISOString().slice(0, 10)}.csv`;

    const success = await triggerCsvDownload(filename, csv);
    if (success) {
      showToast('Analytics report exported successfully.', 'success');
    } else {
      showToast('Failed to export analytics report.', 'error');
    }
  };




  const handleCreateAccount = async () => {
    const errors: typeof newUserErrors = {};

    if (!newUserFirstName?.trim()) {
      errors.firstName = 'Please fill the Firstname.';
    }
    if (!newUserLastName?.trim()) {
      errors.lastName = 'Please fill the Lastname.';
    }
    if (!newUserEmail?.trim()) {
      errors.email = 'Please fill the Email Username.';
    } else {
      const finalEmail = newUserEmail.includes('@') ? newUserEmail.trim() : newUserEmail.trim() + '@jmc.edu.ph';
      if (!finalEmail.toLowerCase().endsWith('@jmc.edu.ph')) {
        errors.email = 'Only @jmc.edu.ph email addresses are allowed.';
      }
    }
    if (!newUserPassword?.trim()) {
      errors.password = 'Please fill the Password.';
    }
    if (!newUserRole) {
      errors.role = 'Please select the Role.';
    }
    if (!newUserDepartment?.trim()) {
      errors.department = 'Please select or add a valid department first.';
    }

    if (Object.keys(errors).length > 0) {
      setNewUserErrors(errors);
      return;
    }
    setNewUserErrors({});

    const finalEmail = newUserEmail.includes('@') ? newUserEmail.trim() : newUserEmail.trim() + '@jmc.edu.ph';

    try {
      const randomValues = new Uint32Array(1);
      const cryptoSource = typeof globalThis.crypto?.getRandomValues === 'function'
        ? globalThis.crypto
        : null;
      const randomNumber = cryptoSource
        ? cryptoSource.getRandomValues(randomValues)[0] % 90000
        : Date.now() % 90000;
      const generatedEmpId = 'EMP-' + String(10000 + randomNumber).padStart(5, '0');
      const res = await usersApi.create({
        employee_id: generatedEmpId,
        first_name: newUserFirstName,
        last_name: newUserLastName,
        email: finalEmail,
        password: newUserPassword,
        role: granularRoleFor(newUserRole, newUserDepartment),
        department: newUserDepartment,
        position: (selectedProgramHead?.program_name
          ? (newUserRole === 'requestor' ? `${selectedProgramHead.program_name} Requestor` : `${selectedProgramHead.program_name} Program Head`)
          : newUserPosition) || undefined,
        program_head_id: selectedProgramHead?.id || undefined,
      });
      const u = res.data.data;
      if (selectedProgramHead?.id && u?.id && granularRoleFor(newUserRole, newUserDepartment) === 'office_head') {
        try {
          await programHeadsApi.update(selectedProgramHead.id, { user_id: u.id });
        } catch (linkErr) {
          console.warn('Could not link user_id to program head', linkErr);
        }
      }
      const newAccount = {
        ...u,
        role: u.roles && u.roles.length > 0 ? u.roles[0] : 'requestor',
        created_at: new Date(u.created_at).toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' }),
      };
      const updatedUsers = [newAccount, ...users];
      setUsers(updatedUsers);
      setNewUserEmail(''); setNewUserPassword(''); setNewUserFirstName(''); setNewUserLastName('');
      setSelectedProgramHeadId(null);
      setNewUserErrors({});
      showToast('Institutional account created! Login credentials emailed to user.', 'success');
    } catch (e: any) {
      showToast('Failed to create account: ' + (e.response?.data?.message || e.message), 'error');
    }
  };

  const handleDeleteUser = async (id: any) => {
    setConfirmDeleteUserId(id);
    const u = users.find(u => String(u.id) === String(id));
    setConfirmDeleteUserEmail(u?.email || '');
  };

  const handleConfirmDeleteUser = async () => {
    const id = confirmDeleteUserId;
    if (!id) return;
    try {
      await usersApi.delete(id);
      const updated = users.filter(u => String(u.id) !== String(id));
      setUsers(updated);
      showToast('User account deleted successfully.', 'success');
    } catch (e: any) {
      showToast('Failed to delete user: ' + (e.response?.data?.message || e.message), 'error');
    } finally {
      setConfirmDeleteUserId(null);
      setConfirmDeleteUserEmail('');
    }
  };

  const handleSaveEditedRole = async (id: string) => {
    try {
      // Preserve the exact granular role unless the category actually changed
      const roleToSend = roleCategoryOf(editingUserOriginalRole) === editingUserRole
        ? editingUserOriginalRole
        : granularRoleFor(editingUserRole, editingUserDept);
      await usersApi.update(id, { role: roleToSend });
      const updated = users.map(u => u.id === id ? { ...u, role: roleToSend } : u);
      setUsers(updated);
      setEditingUserId(null);
      showToast('User role updated successfully!', 'success');
    } catch (e: any) {
      showToast('Failed to update role.', 'error');
    }
  };

  // ── Profile Modal Handlers ──
  const handleOpenProfile = (u: any) => {
    setSelectedUser(u);
    setProfileFirstName(u.first_name || '');
    setProfileMiddleName(u.middle_name || '');
    setProfileLastName(u.last_name || '');
    setProfileEmail(u.email || '');
    setProfilePhone(u.phone || '');
    setProfilePosition(u.position || '');
    setProfileDepartment(u.department || '');
    const initPhId = u.program_head_id || u.program_head?.id || '';
    setProfileProgramHeadId(initPhId ? String(initPhId) : '');
    setProfileRole(roleCategoryOf(u.role || 'requestor'));
    setProfileOriginalRole(u.role || 'requestor');
    setProfileStatus(u.status || 'active');
    setProfilePassword('');
    setProfilePasswordConfirmation('');
  };

  const handleCloseProfile = () => {
    setSelectedUser(null);
    setProfilePassword('');
    setProfilePasswordConfirmation('');
    setProfileErrors({});
  };

  const handleSaveProfile = async () => {
    if (!selectedUser) return;
    const errors: typeof profileErrors = {};

    if (!profileFirstName?.trim()) {
      errors.firstName = 'Please fill the Firstname.';
    }
    if (!profileLastName?.trim()) {
      errors.lastName = 'Please fill the Lastname.';
    }
    if (!profileEmail?.trim()) {
      errors.email = 'Please fill the Email.';
    }
    if (!profileDepartment?.trim()) {
      errors.department = 'Please select the Department.';
    }

    if (Object.keys(errors).length > 0) {
      setProfileErrors(errors);
      return;
    }
    setProfileErrors({});
    setSavingProfile(true);
    try {
      const roleToSend = roleCategoryOf(profileOriginalRole) === profileRole
        ? profileOriginalRole
        : granularRoleFor(profileRole, profileDepartment);
      const payload: any = {
        first_name: profileFirstName,
        last_name: profileLastName,
        email: profileEmail,
        department: profileDepartment,
        role: roleToSend,
        status: profileStatus,
      };
      if (profileMiddleName) payload.middle_name = profileMiddleName;
      if (profilePhone) payload.phone = profilePhone;
      const selectedProfileProgram = profileDeptPrograms.find((ph: any) => String(ph.id) === String(profileProgramHeadId));
      payload.program_head_id = selectedProfileProgram ? Number(selectedProfileProgram.id) : null;
      payload.position = selectedProfileProgram?.program_name
        ? (profileRole === 'requestor' ? `${selectedProfileProgram.program_name} Requestor` : `${selectedProfileProgram.program_name} Program Head`)
        : autoPositionFor(profileRole, profileDepartment);

      if (profilePassword) {
        if (profilePassword !== profilePasswordConfirmation) {
          showToast('Password confirmation does not match.', 'warning');
          setSavingProfile(false);
          return;
        }
        payload.password = profilePassword;
        payload.password_confirmation = profilePasswordConfirmation;
      }

      const res = await usersApi.update(selectedUser.id, payload);
      const updatedUser = res.data.data;
      // Refresh user list in-place
      const updatedList = users.map(u => String(u.id) === String(selectedUser.id) ? {
        ...u,
        first_name: updatedUser.first_name,
        last_name: updatedUser.last_name,
        email: updatedUser.email,
        department: updatedUser.department,
        role: updatedUser.roles && updatedUser.roles.length > 0 ? updatedUser.roles[0] : updatedUser.role,
        status: updatedUser.status,
        photo_url: updatedUser.photo_url,
        position: updatedUser.position,
        program_head_id: updatedUser.program_head_id,
        assigned_program: updatedUser.assigned_program,
        program_head: updatedUser.program_head,
      } : u);
      setUsers(updatedList);
      showToast('Profile updated successfully!', 'success');

      // If the edited user is the currently logged-in user, sync global state
      if (user && String(selectedUser.id) === String(user.id)) {
        await setUser({
          ...user,
          first_name: updatedUser.first_name,
          last_name: updatedUser.last_name,
          name: `${updatedUser.first_name} ${updatedUser.last_name}`.trim(),
          email: updatedUser.email,
          department: updatedUser.department,
          role: updatedUser.roles && updatedUser.roles.length > 0 ? updatedUser.roles[0] : updatedUser.role,
          photo_url: updatedUser.photo_url,
          program_head_id: updatedUser.program_head_id,
          assigned_program: updatedUser.assigned_program,
          program_head: updatedUser.program_head,
        });
      }

      handleCloseProfile();
    } catch (e: any) {
      showToast('Failed to update profile: ' + (e.response?.data?.message || e.message), 'error');
    } finally {
      setSavingProfile(false);
    }
  };

  const isLargeScreen = width > 1024;
  const isTablet = width > 768;

  const getRoleBadgeDetails = (role: string) => {
    switch (role) {
      case 'admin': return { label: 'ADMINISTRATOR', color: '#1E40AF', bgColor: '#DBEAFE' };
      case 'approver': return { label: 'APPROVER', color: '#B45309', bgColor: '#FEF3C7' };
      case 'requestor': return { label: 'REQUESTOR', color: '#0F766E', bgColor: '#CCFBF1' };
      case 'content_requestor': return { label: 'CONTENT REQUESTOR', color: '#0F766E', bgColor: '#CCFBF1' };
      // legacy
      case 'it_publisher': return { label: 'IT ADMIN', color: '#1E40AF', bgColor: '#DBEAFE' };
      case 'vice_president': return { label: 'VICE PRESIDENT', color: '#B45309', bgColor: '#FEF3C7' };
      case 'office_head':
      case 'department_head': return { label: 'DEPARTMENT HEAD', color: '#92400E', bgColor: '#FEF3C7' };
      case 'imc_qa_checker': return { label: 'INTEGRATED MARKETING COMMUNICATIONS', color: '#6366F1', bgColor: '#E0E7FF' };
      default: return { label: role.toUpperCase(), color: Colors.textPrimary, bgColor: Colors.background };
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'pending_review': return { dotColor: '#D97706', textColor: '#854D0E' };
      case 'approved': return { dotColor: '#16A34A', textColor: '#15803D' };
      case 'revision_requested': return { dotColor: '#DC2626', textColor: '#B91C1C' };
      default: return { dotColor: Colors.textSecondary, textColor: Colors.textPrimary };
    }
  };

  const filteredUsers = React.useMemo(() => {
    const q = (userFilter || '').trim().toLowerCase();
    if (!q) return users;
    return users.filter(u =>
      (u.email || '').toLowerCase().includes(q) ||
      (u.first_name || '').toLowerCase().includes(q) ||
      (u.last_name || '').toLowerCase().includes(q) ||
      (u.department || '').toLowerCase().includes(q)
    );
  }, [users, userFilter]);
  const postsToShow = statusFilter === 'all' ? allMockPosts : allMockPosts.filter(p => p.status === statusFilter);

  const filteredTablePosts = mockTablePosts.filter((post) => {
    const matchesSearch = requestsSearch === '' ||
      post.title.toLowerCase().includes(requestsSearch.toLowerCase()) ||
      post.requestedBy.toLowerCase().includes(requestsSearch.toLowerCase());

    let matchesStatus = true;
    if (requestsStatus !== 'All Status') {
      if (requestsStatus === 'Pending') {
        matchesStatus = ['pending_office_head', 'pending_vice_president', 'pending_imc_qa', 'publishing', 'draft'].includes(post.rawStatus);
      } else if (requestsStatus === 'Published') {
        matchesStatus = ['published', 'approved', 'partially_published'].includes(post.rawStatus);
      } else if (requestsStatus === 'Partial') {
        matchesStatus = post.rawStatus === 'partially_published';
      } else if (requestsStatus === 'Failed') {
        matchesStatus = post.rawStatus === 'publish_failed';
      } else if (requestsStatus === 'Rejected') {
        matchesStatus = ['rejected', 'returned_for_revision'].includes(post.rawStatus);
      } else if (requestsStatus === 'Draft' || requestsStatus === 'Drafts') {
        matchesStatus = post.rawStatus === 'draft';
      }
    }

    const matchesDept = requestsDept === 'All Departments' || post.department === requestsDept;

    let matchesDate = true;
    if (requestsDate !== 'All Time') {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const postDate = new Date(post.rawDate || Date.now());
      postDate.setHours(0, 0, 0, 0);
      const diffTime = today.getTime() - postDate.getTime();
      const diffDays = Math.floor(diffTime / (1000 * 3600 * 24));
      
      if (requestsDate === 'Today') {
        matchesDate = diffDays === 0;
      } else if (requestsDate === 'Yesterday') {
        matchesDate = diffDays === 1;
      } else if (requestsDate === 'Last 7 Days') {
        matchesDate = diffDays >= 0 && diffDays <= 7;
      } else if (requestsDate === 'Last 30 Days') {
        matchesDate = diffDays >= 0 && diffDays <= 30;
      } else if (requestsDate === 'Custom Range') {
        const start = new Date(requestsCustomStartDate);
        const end = new Date(requestsCustomEndDate);
        if (!isNaN(start.getTime()) && !isNaN(end.getTime())) {
            const raw = new Date(post.rawDate || Date.now());
            matchesDate = raw >= start && raw <= new Date(end.getTime() + 86400000);
        }
      }
    }

    return matchesSearch && matchesStatus && matchesDept && matchesDate;
  }).sort((a, b) => {
    const timeA = a.rawDate ? new Date(a.rawDate).getTime() : 0;
    const timeB = b.rawDate ? new Date(b.rawDate).getTime() : 0;
    return requestsSortOrder === 'desc' ? timeB - timeA : timeA - timeB;
  });

  const paginatedTablePosts = filteredTablePosts.slice((postsPage - 1) * postsPerPage, postsPage * postsPerPage);

  useEffect(() => {
    setPostsPage(1);
  }, [requestsSearch, statusFilter, activeTab]);

  const computedStats = React.useMemo(() => {
    return {
      total: mockTablePosts.length,
      published: mockTablePosts.filter((p: any) => ['published', 'approved'].includes(p.rawStatus)).length,
      pending: mockTablePosts.filter((p: any) => ['pending_office_head', 'pending_vice_president', 'pending_imc_qa', 'publishing'].includes(p.rawStatus)).length,
      draft: mockTablePosts.filter((p: any) => p.rawStatus === 'draft').length,
    };
  }, [mockTablePosts]);

  const handleOpenPostById = React.useCallback(async (postId: string | number) => {
    const targetId = String(postId);
    const localMatch = mockTablePosts.find((p: any) => String(p.id) === targetId);
    if (localMatch) {
      const firstPlat = localMatch.platforms?.[0];
      if (firstPlat === 'instagram' || firstPlat === 'ig') setPreviewPlatformTab('instagram');
      else if (firstPlat === 'wordpress' || firstPlat === 'website' || firstPlat === 'portal') setPreviewPlatformTab('wordpress');
      else setPreviewPlatformTab('facebook');
      setPreviewPost(localMatch);
      return;
    }
    try {
      const res = await postsApi.get(Number(postId));
      const postObj = res.data?.data || res.data;
      if (postObj) {
        const mapped = mapSinglePostToTableRow(postObj);
        const firstPlat = mapped.platforms?.[0];
        if (firstPlat === 'instagram' || firstPlat === 'ig') setPreviewPlatformTab('instagram');
        else if (firstPlat === 'wordpress' || firstPlat === 'website' || firstPlat === 'portal') setPreviewPlatformTab('wordpress');
        else setPreviewPlatformTab('facebook');
        setPreviewPost(mapped);
      }
    } catch (e) {
      console.warn('Could not open post by id', postId, e);
    }
  }, [mockTablePosts, mapSinglePostToTableRow]);

  useEffect(() => {
    if (params.postId) {
      handleOpenPostById(String(params.postId));
    }
  }, [params.postId, handleOpenPostById]);

  return (
    <DashboardShell
      title="IT Admin Panel"
      activeTab={activeTab as string}
      onTabChange={handleTabChange}
      onOpenPost={handleOpenPostById}
      backgroundImage={require('../../../assets/images/jmcbg2.jpeg')}
      departmentName={user?.department}
      userPhotoUrl={profilePhotoUrl}
    >
      {/* Title block removed as requested */}

      {/* GLOBAL TOAST NOTIFICATION DELETED - NOW USING GLOBAL ALERT MODAL */}

      {/* ── OVERVIEW TAB ── */}
      {activeTab === 'overview' && (
        <>
          <View style={[styles.dashboardHeaderRow, { marginBottom: 20 }, !isTablet && { flexDirection: 'column', alignItems: 'flex-start' }]}>
            <View>
              <Text style={[styles.welcomeTitle, !isTablet && { fontSize: 18 }]}>Welcome, {greetingUserName}</Text>
              <Text style={styles.welcomeSubtitle}>
                Here is an overview of institutional content submissions and publishing queues.
              </Text>
            </View>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 24, justifyContent: 'space-between', width: '100%' }}>
            {/* Stat Card 1: TOTAL CONTENT */}
            <TouchableOpacity style={{ width: isTablet ? '23.5%' : '47.5%', maxWidth: isTablet ? '23.5%' : '47.5%', flexShrink: 0, minWidth: 0, overflow: 'hidden', marginBottom: 8, ...(Platform.OS === 'web' ? ({ boxSizing: 'border-box' } as any) : {}) }} onPress={() => setRequestsStatus('All Status')} activeOpacity={0.8}>
              <Card style={{ padding: 10, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 88, borderRadius: 16, borderWidth: requestsStatus === 'All Status' ? 2 : 1.5, borderColor: requestsStatus === 'All Status' ? Colors.textPrimary : Colors.border, backgroundColor: Colors.surface, width: '100%', maxWidth: '100%', overflow: 'hidden', ...(Platform.OS === 'web' ? ({ boxSizing: 'border-box' } as any) : {}) }}>
                <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: '#F3E8FF', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                  <Ionicons name="document-text" size={17} color="#7C3AED" />
                </View>
                <View style={{ flex: 1, minWidth: 0, flexShrink: 1, overflow: 'hidden' }}>
                  <Text style={{ fontSize: 9, fontWeight: '800', color: Colors.textSecondary, marginBottom: 2, textTransform: 'uppercase', letterSpacing: 0.3 }} numberOfLines={1} ellipsizeMode="tail">TOTAL CONTENT</Text>
                  <Text style={{ fontSize: 22, fontWeight: '900', color: Colors.textPrimary, lineHeight: 26 }}>{computedStats.total}</Text>
                  <Text style={{ fontSize: 9, color: Colors.textSecondary, marginTop: 1, fontWeight: '500' }} numberOfLines={1} ellipsizeMode="tail">All content requests</Text>
                </View>
              </Card>
            </TouchableOpacity>

            {/* Stat Card 2: PENDING */}
            <TouchableOpacity style={{ width: isTablet ? '23.5%' : '47.5%', maxWidth: isTablet ? '23.5%' : '47.5%', flexShrink: 0, minWidth: 0, overflow: 'hidden', marginBottom: 8, ...(Platform.OS === 'web' ? ({ boxSizing: 'border-box' } as any) : {}) }} onPress={() => setRequestsStatus('Pending')} activeOpacity={0.8}>
              <Card style={{ padding: 10, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 88, borderRadius: 16, borderWidth: requestsStatus === 'Pending' ? 2 : 1.5, borderColor: requestsStatus === 'Pending' ? Colors.textPrimary : Colors.border, backgroundColor: Colors.surface, width: '100%', maxWidth: '100%', overflow: 'hidden', ...(Platform.OS === 'web' ? ({ boxSizing: 'border-box' } as any) : {}) }}>
                <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: '#FFE4E6', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                  <Ionicons name="time" size={17} color="#E11D48" />
                </View>
                <View style={{ flex: 1, minWidth: 0, flexShrink: 1, overflow: 'hidden' }}>
                  <Text style={{ fontSize: 9, fontWeight: '800', color: Colors.textSecondary, marginBottom: 2, textTransform: 'uppercase', letterSpacing: 0.3 }} numberOfLines={1} ellipsizeMode="tail">PENDING</Text>
                  <Text style={{ fontSize: 22, fontWeight: '900', color: Colors.textPrimary, lineHeight: 26 }}>{computedStats.pending}</Text>
                  <Text style={{ fontSize: 9, color: Colors.textSecondary, marginTop: 1, fontWeight: '500' }} numberOfLines={1} ellipsizeMode="tail">Awaiting approval</Text>
                </View>
              </Card>
            </TouchableOpacity>

            {/* Stat Card 3: APPROVED & PUBLISHED */}
            <TouchableOpacity style={{ width: isTablet ? '23.5%' : '47.5%', maxWidth: isTablet ? '23.5%' : '47.5%', flexShrink: 0, minWidth: 0, overflow: 'hidden', marginBottom: 8, ...(Platform.OS === 'web' ? ({ boxSizing: 'border-box' } as any) : {}) }} onPress={() => setRequestsStatus('Published')} activeOpacity={0.8}>
              <Card style={{ padding: 10, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 88, borderRadius: 16, borderWidth: requestsStatus === 'Published' ? 2 : 1.5, borderColor: requestsStatus === 'Published' ? Colors.textPrimary : Colors.border, backgroundColor: Colors.surface, width: '100%', maxWidth: '100%', overflow: 'hidden', ...(Platform.OS === 'web' ? ({ boxSizing: 'border-box' } as any) : {}) }}>
                <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: '#E0F2FE', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                  <Ionicons name="checkmark-circle" size={17} color="#0284C7" />
                </View>
                <View style={{ flex: 1, minWidth: 0, flexShrink: 1, overflow: 'hidden' }}>
                  <Text style={{ fontSize: 9, fontWeight: '800', color: Colors.textSecondary, marginBottom: 2, textTransform: 'uppercase', letterSpacing: 0.3 }} numberOfLines={1} ellipsizeMode="tail">APPROVED & PUBLISHED</Text>
                  <Text style={{ fontSize: 22, fontWeight: '900', color: Colors.textPrimary, lineHeight: 26 }}>{computedStats.published}</Text>
                  <Text style={{ fontSize: 9, color: Colors.textSecondary, marginTop: 1, fontWeight: '500' }} numberOfLines={1} ellipsizeMode="tail">Ready or live</Text>
                </View>
              </Card>
            </TouchableOpacity>

            {/* Stat Card 4: DRAFTS */}
            <TouchableOpacity style={{ width: isTablet ? '23.5%' : '47.5%', maxWidth: isTablet ? '23.5%' : '47.5%', flexShrink: 0, minWidth: 0, overflow: 'hidden', marginBottom: 8, ...(Platform.OS === 'web' ? ({ boxSizing: 'border-box' } as any) : {}) }} onPress={() => setRequestsStatus('Drafts')} activeOpacity={0.8}>
              <Card style={{ padding: 10, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 88, borderRadius: 16, borderWidth: requestsStatus === 'Drafts' ? 2 : 1.5, borderColor: requestsStatus === 'Drafts' ? Colors.textPrimary : Colors.border, backgroundColor: Colors.surface, width: '100%', maxWidth: '100%', overflow: 'hidden', ...(Platform.OS === 'web' ? ({ boxSizing: 'border-box' } as any) : {}) }}>
                <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: '#DCFCE7', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                  <Ionicons name="document-text" size={17} color="#16A34A" />
                </View>
                <View style={{ flex: 1, minWidth: 0, flexShrink: 1, overflow: 'hidden' }}>
                  <Text style={{ fontSize: 9, fontWeight: '800', color: Colors.textSecondary, marginBottom: 2, textTransform: 'uppercase', letterSpacing: 0.3 }} numberOfLines={1} ellipsizeMode="tail">DRAFTS</Text>
                  <Text style={{ fontSize: 22, fontWeight: '900', color: Colors.textPrimary, lineHeight: 26 }}>{computedStats.draft}</Text>
                  <Text style={{ fontSize: 9, color: Colors.textSecondary, marginTop: 1, fontWeight: '500' }} numberOfLines={1} ellipsizeMode="tail">Work in progress</Text>
                </View>
              </Card>
            </TouchableOpacity>
          </View>

          {/* ── ALL CONTENT REQUESTS TABLE ── */}
          <Card style={{ padding: 0, overflow: 'visible', borderWidth: 1, borderColor: '#e5e7eb', zIndex: 10 }}>
            {/* Table Controls */}
            <View style={{ padding: 14, borderBottomWidth: 1, borderBottomColor: '#f3f4f6', zIndex: 20 }}>
              {/* Top Row: Title + Search */}
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, width: '100%' }}>
                <Text style={{ fontSize: 18, fontWeight: '800', color: Colors.textPrimary }}>All Content Requests</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: '#f8fafc', borderRadius: 8, paddingHorizontal: 10, height: 36, borderWidth: 1, borderColor: '#e2e8f0', flex: 1, maxWidth: 240, minWidth: 140 }}>
                  <Ionicons name="search-outline" size={16} color="#94a3b8" style={{ marginRight: 6 }} />
                  <TextInput
                    id="search-requests"
                    placeholder="Search requests..."
                    placeholderTextColor="#94a3b8"
                    style={{ fontSize: 13, flex: 1, outlineStyle: 'none' } as any}
                    value={requestsSearch}
                    onChangeText={setRequestsSearch}
                  />
                </View>
              </View>

              {/* Bottom Row: Inline Filters */}
              <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 12, zIndex: 40 }}>
                {/* All Departments */}
                <View style={{ position: 'relative', zIndex: isRequestsDeptDropdownOpen ? 100 : 50 }}>
                  <TouchableOpacity
                    style={{ flexDirection: 'row', alignItems: 'center', height: 34, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: '#e2e8f0', backgroundColor: '#fff' }}
                    onPress={() => {
                      setIsRequestsDeptDropdownOpen(!isRequestsDeptDropdownOpen);
                      setIsRequestsStatusDropdownOpen(false);
                      setIsRequestsDateDropdownOpen(false);
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '600', color: Colors.textPrimary, marginRight: 6 }} numberOfLines={1}>{requestsDept}</Text>
                    <Ionicons name="chevron-down-outline" size={13} color={Colors.textSecondary} />
                  </TouchableOpacity>

                  {isRequestsDeptDropdownOpen && (
                    <ScrollView style={{ position: 'absolute', top: 38, left: 0, right: 'auto', backgroundColor: '#fff', borderRadius: 8, padding: 6, borderWidth: 1, borderColor: '#e2e8f0', minWidth: 180, maxHeight: 260, shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.1, shadowRadius: 12, elevation: 5, zIndex: 999 }} nestedScrollEnabled>
                      <TouchableOpacity
                        style={{ paddingVertical: 7, paddingHorizontal: 10, borderRadius: 6, backgroundColor: requestsDept === 'All Departments' ? '#f1f5f9' : 'transparent' }}
                        onPress={() => {
                          setRequestsDept('All Departments');
                          setIsRequestsDeptDropdownOpen(false);
                        }}
                      >
                        <Text style={{ fontSize: 12, color: requestsDept === 'All Departments' ? Colors.primary : Colors.textPrimary, fontWeight: requestsDept === 'All Departments' ? '600' : '400' }}>All Departments</Text>
                      </TouchableOpacity>
                      {departmentsList.filter((d: any) => !d.is_system).map((d: any) => (
                        <TouchableOpacity
                          key={d.id}
                          style={{ paddingVertical: 7, paddingHorizontal: 10, borderRadius: 6, backgroundColor: requestsDept === d.display_name ? '#f1f5f9' : 'transparent' }}
                          onPress={() => {
                            setRequestsDept(d.display_name);
                            setIsRequestsDeptDropdownOpen(false);
                          }}
                        >
                          <Text style={{ fontSize: 12, color: requestsDept === d.display_name ? Colors.primary : Colors.textPrimary, fontWeight: requestsDept === d.display_name ? '600' : '400' }}>{d.display_name}</Text>
                        </TouchableOpacity>
                      ))}
                    </ScrollView>
                  )}
                </View>

                {/* All Status */}
                <View style={{ position: 'relative', zIndex: isRequestsStatusDropdownOpen ? 100 : 50 }}>
                  <TouchableOpacity
                    style={{ flexDirection: 'row', alignItems: 'center', height: 34, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: '#e2e8f0', backgroundColor: '#fff' }}
                    onPress={() => {
                      setIsRequestsStatusDropdownOpen(!isRequestsStatusDropdownOpen);
                      setIsRequestsDeptDropdownOpen(false);
                      setIsRequestsDateDropdownOpen(false);
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '600', color: Colors.textPrimary, marginRight: 6 }}>{requestsStatus}</Text>
                    <Ionicons name="chevron-down-outline" size={13} color={Colors.textSecondary} />
                  </TouchableOpacity>

                  {isRequestsStatusDropdownOpen && (
                    <View style={{ position: 'absolute', top: 38, left: 0, right: 'auto', backgroundColor: '#fff', borderRadius: 8, padding: 6, borderWidth: 1, borderColor: '#e2e8f0', minWidth: 140, shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.1, shadowRadius: 12, elevation: 5, zIndex: 999 }}>
                      {['All Status', 'Pending', 'Published', 'Partial', 'Failed', 'Rejected', 'Draft'].map((opt: any) => (
                        <TouchableOpacity
                          key={opt}
                          style={{ paddingVertical: 7, paddingHorizontal: 10, borderRadius: 6, backgroundColor: requestsStatus === opt ? '#f1f5f9' : 'transparent' }}
                          onPress={() => {
                            setRequestsStatus(opt);
                            setIsRequestsStatusDropdownOpen(false);
                          }}
                        >
                          <Text style={{ fontSize: 12, color: requestsStatus === opt ? Colors.primary : Colors.textPrimary, fontWeight: requestsStatus === opt ? '600' : '400' }}>{opt}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}
                </View>

                {/* All Time (With Calendar Icon) */}
                <View style={{ position: 'relative', zIndex: isRequestsDateDropdownOpen ? 100 : 50 }}>
                  <TouchableOpacity
                    style={{ flexDirection: 'row', alignItems: 'center', height: 34, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: '#e2e8f0', backgroundColor: '#fff' }}
                    onPress={() => {
                      setIsRequestsDateDropdownOpen(!isRequestsDateDropdownOpen);
                      setIsRequestsDeptDropdownOpen(false);
                      setIsRequestsStatusDropdownOpen(false);
                    }}
                  >
                    <Ionicons name="calendar-outline" size={13} color={Colors.textSecondary} style={{ marginRight: 5 }} />
                    <Text style={{ fontSize: 12, fontWeight: '600', color: Colors.textPrimary, marginRight: 6 }}>{requestsDate}</Text>
                    <Ionicons name="chevron-down-outline" size={13} color={Colors.textSecondary} />
                  </TouchableOpacity>

                  {isRequestsDateDropdownOpen && (
                    <View style={{ position: 'absolute', top: 38, right: 0, left: 'auto', backgroundColor: '#fff', borderRadius: 8, padding: 6, borderWidth: 1, borderColor: '#e2e8f0', minWidth: 180, shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.1, shadowRadius: 12, elevation: 5, zIndex: 999 }}>
                      {['All Time', 'Today', 'Yesterday', 'Last 7 Days', 'Last 30 Days', 'Custom Range'].map((opt: any) => (
                        <TouchableOpacity
                          key={opt}
                          style={{ paddingVertical: 7, paddingHorizontal: 10, borderRadius: 6, backgroundColor: requestsDate === opt ? '#f1f5f9' : 'transparent' }}
                          onPress={() => {
                            setRequestsDate(opt);
                            if (opt !== 'Custom Range') setIsRequestsDateDropdownOpen(false);
                          }}
                        >
                          <Text style={{ fontSize: 12, color: requestsDate === opt ? Colors.primary : Colors.textPrimary, fontWeight: requestsDate === opt ? '600' : '400' }}>{opt}</Text>
                        </TouchableOpacity>
                      ))}
                      
                      {requestsDate === 'Custom Range' && (
                        <View style={{ padding: 8, marginTop: 4, borderTopWidth: 1, borderTopColor: '#e2e8f0' }}>
                          <Text style={{ fontSize: 11, color: Colors.textSecondary, marginBottom: 4 }}>Start Date</Text>
                          <input type="date" style={{ height: 30, fontSize: 12, borderRadius: 6, border: '1px solid #e2e8f0', paddingLeft: 6, paddingRight: 6, outline: 'none', backgroundColor: '#fff', width: '100%', marginBottom: 6 }} value={requestsCustomStartDate} onChange={(e) => setRequestsCustomStartDate(e.target.value)} />
                          <Text style={{ fontSize: 11, color: Colors.textSecondary, marginBottom: 4 }}>End Date</Text>
                          <input type="date" style={{ height: 30, fontSize: 12, borderRadius: 6, border: '1px solid #e2e8f0', paddingLeft: 6, paddingRight: 6, outline: 'none', backgroundColor: '#fff', width: '100%', marginBottom: 6 }} value={requestsCustomEndDate} onChange={(e) => setRequestsCustomEndDate(e.target.value)} />
                          <TouchableOpacity 
                            style={{ backgroundColor: Colors.primary, paddingVertical: 6, borderRadius: 6, alignItems: 'center', marginTop: 2 }}
                            onPress={() => setIsRequestsDateDropdownOpen(false)}
                          >
                            <Text style={{ color: '#fff', fontSize: 11, fontWeight: '600' }}>Apply</Text>
                          </TouchableOpacity>
                        </View>
                      )}
                    </View>
                  )}
                </View>
              </View>
            </View>

            {/* Table Header */}
            <ScrollView horizontal={isTablet} showsHorizontalScrollIndicator={false} style={{ width: '100%' }} contentContainerStyle={{ flexGrow: 1 }}>
              <View style={{ flex: 1, minWidth: isTablet ? 1000 : 'auto' }}>
                {isTablet && (
                  <View style={{ flexDirection: 'row', paddingHorizontal: 20, paddingVertical: 12, backgroundColor: '#f9fafb', borderBottomWidth: 1, borderBottomColor: '#f3f4f6' }}>
                    <Text style={{ flex: 2, fontSize: 11, fontWeight: '600', color: '#6b7280' }}>REQUEST TITLE</Text>
                    <Text style={{ flex: 1.5, fontSize: 11, fontWeight: '600', color: '#6b7280' }}>DEPARTMENT</Text>
                    <Text style={{ flex: 1.5, fontSize: 11, fontWeight: '600', color: '#6b7280' }}>REQUESTED BY</Text>
                    <Text style={{ flex: 1.5, fontSize: 11, fontWeight: '600', color: '#6b7280' }}>STATUS</Text>
                    <Text style={{ flex: 1, fontSize: 11, fontWeight: '600', color: '#6b7280' }}>PLATFORMS</Text>
                    <Text style={{ flex: 1.5, fontSize: 11, fontWeight: '600', color: '#6b7280' }}>REQUESTED ON</Text>
                    <Text style={{ width: 80, fontSize: 11, fontWeight: '600', color: '#6b7280', textAlign: 'center' }}>ACTIONS</Text>
                  </View>
                )}

                {/* Table Rows */}
                {paginatedTablePosts.map((post) => (
                  <TouchableOpacity key={post.id} activeOpacity={0.7} onPress={() => setPreviewPost(post)} style={[
                    { paddingHorizontal: 20, paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: '#f3f4f6', cursor: 'pointer' },
                    isTablet ? { flexDirection: 'row', alignItems: 'center' } : { flexDirection: 'column', gap: 12 }
                  ]}>
                    {/* TITLE */}
                    <View style={[{ flexDirection: 'row', alignItems: 'center' }, isTablet ? { flex: 2, paddingRight: 16 } : { width: '100%' }]}>
                      {post.image ? (
                        <Image source={{ uri: post.image }} style={{ width: 48, height: 32, borderRadius: 4, marginRight: 12, backgroundColor: '#F3F4F6' }} resizeMode="cover" />
                      ) : (
                        <View style={{ width: 48, height: 32, borderRadius: 4, marginRight: 12, backgroundColor: '#F3F4F6', alignItems: 'center', justifyContent: 'center' }}>
                          <Ionicons name="image-outline" size={16} color="#9CA3AF" />
                        </View>
                      )}
                      <Text style={{ fontSize: 13, fontWeight: '600', color: Colors.textPrimary, flex: 1 }} numberOfLines={2}>{post.title}</Text>
                    </View>

                    <View style={[isTablet ? { flexDirection: 'row', flex: 7 } : { flexDirection: 'column', gap: 8, paddingLeft: 60 }]}>
                      {/* DEPT & REQ BY (Combined on mobile) */}
                      {!isTablet && (
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                          <Text style={{ fontSize: 12, color: Colors.textSecondary }}>{post.department}</Text>
                          <Text style={{ fontSize: 12, color: Colors.textPrimary }}>{post.requestedBy}</Text>
                        </View>
                      )}
                      
                      {isTablet && (
                        <>
                          <View style={{ flex: 1.5, paddingRight: 12 }}>
                            <Text style={{ fontSize: 12, color: Colors.textPrimary }}>{post.department}</Text>
                          </View>
                          <View style={{ flex: 1.5, paddingRight: 12 }}>
                            <Text style={{ fontSize: 13, color: Colors.textPrimary }}>{post.requestedBy}</Text>
                          </View>
                        </>
                      )}

                      {/* STATUS & PLATFORMS (Combined on mobile) */}
                      {!isTablet ? (
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                          <View style={{
                            backgroundColor: statusBadgeStyle(post.rawStatus).backgroundColor,
                            paddingHorizontal: 8, paddingVertical: 4, borderRadius: 4
                          }}>
                            <Text style={{
                              fontSize: 10, fontWeight: '600', textTransform: 'uppercase',
                              color: statusBadgeStyle(post.rawStatus).color
                            }}>{post.status}</Text>
                          </View>
                          
                          <View style={{ flexDirection: 'row', gap: 6 }}>
                            {post.platforms.includes('facebook') && <Ionicons name="logo-facebook" size={16} color="#1877F2" />}
                            {post.platforms.includes('instagram') && <Ionicons name="logo-instagram" size={16} color="#E1306C" />}
                            {(post.platforms.includes('website') || post.platforms.includes('portal') || post.platforms.includes('wordpress')) && <Ionicons name="globe-outline" size={16} color="#3b82f6" />}
                          </View>
                        </View>
                      ) : (
                        <>
                          {/* STATUS (Tablet) */}
                          <View style={{ flex: 1.5, paddingRight: 12 }}>
                            <View style={{
                              backgroundColor: statusBadgeStyle(post.rawStatus).backgroundColor,
                              paddingHorizontal: 8, paddingVertical: 4, borderRadius: 4, alignSelf: 'flex-start'
                            }}>
                              <Text style={{
                                fontSize: 10, fontWeight: '600', textTransform: 'uppercase',
                                color: statusBadgeStyle(post.rawStatus).color
                              }}>{post.status}</Text>
                            </View>
                          </View>

                          {/* PLATFORMS (Tablet) */}
                          <View style={{ flex: 1, flexDirection: 'row', gap: 6, paddingRight: 12 }}>
                            {post.platforms.includes('facebook') && <Ionicons name="logo-facebook" size={16} color="#1877F2" />}
                            {post.platforms.includes('instagram') && <Ionicons name="logo-instagram" size={16} color="#E1306C" />}
                            {(post.platforms.includes('website') || post.platforms.includes('portal') || post.platforms.includes('wordpress')) && <Ionicons name="globe-outline" size={16} color="#3b82f6" />}
                          </View>
                        </>
                      )}

                      {/* DATE */}
                      {!isTablet ? (
                         <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                            <Text style={{ fontSize: 11, color: Colors.textSecondary }}>Requested on {post.requestedOn} at {post.requestedTime}</Text>
                            <TouchableOpacity
                              disabled={publishingPostId === post.id}
                              onPress={(event: any) => {
                                event?.stopPropagation?.();
                                canPublishStatus(post.rawStatus) ? handlePublish(post.id) : setPreviewPost(post);
                              }}
                              style={{
                                minWidth: canPublishStatus(post.rawStatus) ? 88 : 32,
                                height: 32,
                                borderRadius: 16,
                                backgroundColor: canPublishStatus(post.rawStatus) ? (['publish_failed', 'partially_published'].includes(post.rawStatus) ? (post.rawStatus === 'partially_published' ? '#FEF3C7' : '#FEE2E2') : '#DCFCE7') : '#f3f4f6',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexDirection: 'row',
                                gap: 6,
                                paddingHorizontal: canPublishStatus(post.rawStatus) ? 12 : 0,
                                opacity: publishingPostId === post.id ? 0.6 : 1,
                              }}
                            >
                              <Ionicons 
                                name={canPublishStatus(post.rawStatus) ? (['publish_failed', 'partially_published'].includes(post.rawStatus) ? 'refresh-outline' : 'send-outline') : 'chevron-forward'} 
                                size={16} 
                                color={canPublishStatus(post.rawStatus) ? (post.rawStatus === 'partially_published' ? '#D97706' : (post.rawStatus === 'publish_failed' ? '#DC2626' : '#15803D')) : '#6b7280'} 
                              />
                              {canPublishStatus(post.rawStatus) && (
                                <Text style={{ fontSize: 12, fontWeight: '700', color: post.rawStatus === 'partially_published' ? '#D97706' : (post.rawStatus === 'publish_failed' ? '#DC2626' : '#15803D') }}>
                                  {publishingPostId === post.id ? 'Publishing' : (['publish_failed', 'partially_published'].includes(post.rawStatus) ? 'Retry' : 'Publish')}
                                </Text>
                              )}
                            </TouchableOpacity>
                         </View>
                      ) : (
                        <>
                          {/* DATE (Tablet) */}
                          <View style={{ flex: 1.5, paddingRight: 12 }}>
                            <Text style={{ fontSize: 12, color: Colors.textPrimary }}>{post.requestedOn}</Text>
                            <Text style={{ fontSize: 11, color: '#6b7280', marginTop: 2 }}>{post.requestedTime}</Text>
                          </View>

                          {/* ACTIONS (Tablet) */}
                          <View style={{ width: 80, flexDirection: 'row', justifyContent: 'center' }}>
                            <TouchableOpacity
                              disabled={publishingPostId === post.id}
                              onPress={(event: any) => {
                                event?.stopPropagation?.();
                                canPublishStatus(post.rawStatus) ? handlePublish(post.id) : setPreviewPost(post);
                              }}
                              style={{
                                width: canPublishStatus(post.rawStatus) ? 74 : 32,
                                height: 32,
                                borderRadius: 16,
                                backgroundColor: canPublishStatus(post.rawStatus) ? (['publish_failed', 'partially_published'].includes(post.rawStatus) ? (post.rawStatus === 'partially_published' ? '#FEF3C7' : '#FEE2E2') : '#DCFCE7') : '#f3f4f6',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexDirection: 'row',
                                gap: 4,
                                opacity: publishingPostId === post.id ? 0.6 : 1,
                              }}
                            >
                              <Ionicons 
                                name={canPublishStatus(post.rawStatus) ? (['publish_failed', 'partially_published'].includes(post.rawStatus) ? 'refresh-outline' : 'send-outline') : 'chevron-forward'} 
                                size={16} 
                                color={canPublishStatus(post.rawStatus) ? (post.rawStatus === 'partially_published' ? '#D97706' : (post.rawStatus === 'publish_failed' ? '#DC2626' : '#15803D')) : '#6b7280'} 
                              />
                              {canPublishStatus(post.rawStatus) && (
                                <Text style={{ fontSize: 11, fontWeight: '700', color: post.rawStatus === 'partially_published' ? '#D97706' : (post.rawStatus === 'publish_failed' ? '#DC2626' : '#15803D') }}>
                                  {publishingPostId === post.id ? '...' : (['publish_failed', 'partially_published'].includes(post.rawStatus) ? 'Retry' : 'Publish')}
                                </Text>
                              )}
                            </TouchableOpacity>
                          </View>
                        </>
                      )}
                    </View>
                  </TouchableOpacity>
                ))}

              </View>
            </ScrollView>

            <PaginationControl 
              currentPage={postsPage} 
              totalItems={filteredTablePosts.length} 
              itemsPerPage={postsPerPage} 
              onPageChange={setPostsPage} 
              onItemsPerPageChange={setPostsPerPage}
              itemName="requests" 
            />
          </Card>
        </>
      )}

      {/* ── USER MANAGEMENT TAB ── */}
      {activeTab === 'user-management' && (
        <View style={[styles.userTabContainer, { position: 'relative', zIndex: (isDeptDropdownOpen || isProgramHeadDropdownOpen) ? 99999 : 1, overflow: 'visible' }]}>
          <Card style={[styles.userCard, { position: 'relative', zIndex: (isDeptDropdownOpen || isProgramHeadDropdownOpen) ? 99999 : 1, overflow: 'visible' }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
              <Text style={[styles.sectionHeader, { marginBottom: 0 }]}>Create New Institutional Account</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <TouchableOpacity
                  onPress={handleDownloadExcelTemplate}
                  disabled={isDownloadingExcelTemplate}
                  activeOpacity={0.7}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    borderRadius: 6,
                    backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9',
                    borderWidth: 1,
                    borderColor: isDarkMode ? '#334155' : '#CBD5E1',
                    opacity: isDownloadingExcelTemplate ? 0.7 : 1,
                  }}
                >
                  {isDownloadingExcelTemplate ? (
                    <ActivityIndicator size="small" color={isDarkMode ? '#94A3B8' : '#475569'} />
                  ) : (
                    <Ionicons name="download-outline" size={15} color={isDarkMode ? '#94A3B8' : '#475569'} />
                  )}
                  <Text style={{ fontSize: 12, fontWeight: '600', color: isDarkMode ? '#E2E8F0' : '#334155' }}>
                    {isDownloadingExcelTemplate ? 'Downloading...' : 'Download Template'}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  onPress={() => setIsCsvModalOpen(true)}
                  activeOpacity={0.8}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    borderRadius: 6,
                    backgroundColor: '#1E3A8A',
                  }}
                >
                  <Ionicons name="cloud-upload-outline" size={15} color="#FFFFFF" />
                  <Text style={{ fontSize: 12, fontWeight: '600', color: '#FFFFFF' }}>
                    Import CSV File
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
            {/* Row 1: First Name + Last Name */}
            <View style={[styles.formRow, isTablet ? styles.formRowLayout : styles.formColumnLayout]}>
              <View style={styles.formField}>
                <Text style={[styles.formLabel, newUserErrors.firstName && { color: '#DC2626' }]}>First Name</Text>
                <TextInput
                  style={[
                    styles.formInput,
                    newUserErrors.firstName && { borderColor: '#DC2626', borderWidth: 1.5 }
                  ]}
                  placeholder="e.g. Juan"
                  value={newUserFirstName}
                  onChangeText={(val) => {
                    setNewUserFirstName(val);
                    if (newUserErrors.firstName) setNewUserErrors(prev => ({ ...prev, firstName: undefined }));
                  }}
                />
                {newUserErrors.firstName && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4 }}>
                    <Ionicons name="alert-circle-outline" size={14} color="#DC2626" />
                    <Text style={{ fontSize: 12, color: '#DC2626', fontWeight: '500' }}>
                      {newUserErrors.firstName}
                    </Text>
                  </View>
                )}
              </View>
              <View style={styles.formField}>
                <Text style={[styles.formLabel, newUserErrors.lastName && { color: '#DC2626' }]}>Last Name</Text>
                <TextInput
                  style={[
                    styles.formInput,
                    newUserErrors.lastName && { borderColor: '#DC2626', borderWidth: 1.5 }
                  ]}
                  placeholder="e.g. Dela Cruz"
                  value={newUserLastName}
                  onChangeText={(val) => {
                    setNewUserLastName(val);
                    if (newUserErrors.lastName) setNewUserErrors(prev => ({ ...prev, lastName: undefined }));
                  }}
                />
                {newUserErrors.lastName && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4 }}>
                    <Ionicons name="alert-circle-outline" size={14} color="#DC2626" />
                    <Text style={{ fontSize: 12, color: '#DC2626', fontWeight: '500' }}>
                      {newUserErrors.lastName}
                    </Text>
                  </View>
                )}
              </View>
            </View>
            {/* Row 2: Email + Password */}
            <View style={[styles.formRow, isTablet ? styles.formRowLayout : styles.formColumnLayout]}>
              <View style={styles.formField}>
                <Text style={[styles.formLabel, newUserErrors.email && { color: '#DC2626' }]}>Email Username</Text>
                <View style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  height: 38,
                  borderWidth: newUserErrors.email ? 1.5 : 1,
                  borderColor: newUserErrors.email ? '#DC2626' : Colors.border,
                  borderRadius: 4,
                  backgroundColor: '#fff',
                  overflow: 'hidden'
                }}>
                  <TextInput
                    style={{ flex: 1, height: 38, paddingHorizontal: 10, fontSize: 13, color: '#1A1A2E', outlineStyle: 'none' } as any}
                    placeholder="e.g. juan.delacruz"
                    value={newUserEmail}
                    onChangeText={(val) => {
                      setNewUserEmail(val);
                      if (newUserErrors.email) setNewUserErrors(prev => ({ ...prev, email: undefined }));
                    }}
                    autoCapitalize="none"
                  />
                  <View style={{
                    backgroundColor: Colors.background,
                    paddingHorizontal: 8,
                    height: '100%',
                    justifyContent: 'center',
                    borderLeftWidth: 1,
                    borderLeftColor: newUserErrors.email ? '#DC2626' : Colors.border
                  }}>
                    <Text style={{ fontSize: 12, color: Colors.textSecondary }}>@jmc.edu.ph</Text>
                  </View>
                </View>
                {newUserErrors.email && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4 }}>
                    <Ionicons name="alert-circle-outline" size={14} color="#DC2626" />
                    <Text style={{ fontSize: 12, color: '#DC2626', fontWeight: '500' }}>
                      {newUserErrors.email}
                    </Text>
                  </View>
                )}
              </View>
              <View style={styles.formField}>
                <Text style={[styles.formLabel, newUserErrors.password && { color: '#DC2626' }]}>Password</Text>
                <View style={[
                  styles.passwordInputWrapper,
                  newUserErrors.password && { borderColor: '#DC2626', borderWidth: 1.5 }
                ]}>
                  <TextInput
                    style={styles.passwordInput}
                    placeholder="••••••••"
                    secureTextEntry={!showPassword}
                    value={newUserPassword}
                    onChangeText={(val) => {
                      setNewUserPassword(val);
                      if (newUserErrors.password) setNewUserErrors(prev => ({ ...prev, password: undefined }));
                    }}
                    autoCapitalize="none"
                  />
                  <TouchableOpacity style={styles.passwordToggle} onPress={() => setShowPassword(!showPassword)}>
                    <Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={18} color={Colors.textSecondary} />
                  </TouchableOpacity>
                </View>
                {newUserErrors.password && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4 }}>
                    <Ionicons name="alert-circle-outline" size={15} color="#DC2626" />
                    <Text style={{ fontSize: 12, color: '#DC2626', fontWeight: '500' }}>
                      {newUserErrors.password}
                    </Text>
                  </View>
                )}
              </View>
            </View>
            {/* Row 3: Role (Left) + Department (Middle) + Program Head (Right) */}
            <View style={[
              styles.formRow,
              isTablet ? styles.formRowLayout : styles.formColumnLayout,
              { position: 'relative', zIndex: (isDeptDropdownOpen || isProgramHeadDropdownOpen) ? 99999 : 1 }
            ]}>
              {/* ── Column 1: Role ── */}
              <View style={[styles.formField, { position: 'relative', zIndex: 1 }]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', height: 24, marginBottom: 4 }}>
                  <Text style={[styles.formLabel, { marginBottom: 0 }, newUserErrors.role && { color: '#DC2626' }]} numberOfLines={1}>Role</Text>
                </View>
                <select
                  value={newUserRole}
                  onChange={(e: any) => {
                    setNewUserRole(e.target.value);
                    if (newUserErrors.role) setNewUserErrors(prev => ({ ...prev, role: undefined }));
                  }}
                  style={{
                    height: 38,
                    fontSize: 13,
                    borderRadius: 4,
                    border: newUserErrors.role ? '1.5px solid #DC2626' : '1px solid #E5E7EB',
                    backgroundColor: '#fff',
                    color: '#1A1A2E',
                    paddingLeft: 10,
                    outline: 'none',
                    cursor: 'pointer',
                    width: '100%'
                  }}
                >
                  {ROLE_CATEGORIES.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                </select>
                {newUserErrors.role && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4 }}>
                    <Ionicons name="alert-circle-outline" size={14} color="#DC2626" />
                    <Text style={{ fontSize: 12, color: '#DC2626', fontWeight: '500' }}>
                      {newUserErrors.role}
                    </Text>
                  </View>
                )}
              </View>

              {/* ── Column 2: Department ── */}
              <View style={[styles.formField, { position: 'relative', zIndex: isDeptDropdownOpen ? 999999 : 10 }]}>
                {/* Header: Label + Add/Delete buttons */}
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', height: 24, marginBottom: 4 }}>
                  <Text style={[styles.formLabel, { marginBottom: 0, flexShrink: 1, marginRight: 4 }, newUserErrors.department && { color: '#DC2626' }]} numberOfLines={1}>
                    Department
                  </Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <TouchableOpacity
                      style={{
                        paddingHorizontal: 7,
                        paddingVertical: 2,
                        borderRadius: 4,
                        backgroundColor: newUserRole === 'admin' ? '#F3F4F6' : '#EFF6FF',
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 3,
                        opacity: newUserRole === 'admin' ? 0.65 : 1
                      }}
                      onPress={handleAddDepartment}
                      disabled={newUserRole === 'admin'}
                    >
                      <Ionicons name="add-circle-outline" size={14} color={newUserRole === 'admin' ? '#9CA3AF' : '#1E40AF'} />
                      <Text style={{ fontSize: 11, fontWeight: '700', color: newUserRole === 'admin' ? '#9CA3AF' : '#1E40AF' }}>Add</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={{
                        paddingHorizontal: 7,
                        paddingVertical: 2,
                        borderRadius: 4,
                        backgroundColor: selectedDepartment?.is_system || !newUserDepartment ? '#F3F4F6' : '#FEF2F2',
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 3,
                        opacity: selectedDepartment?.is_system || !newUserDepartment ? 0.65 : 1
                      }}
                      onPress={handleDeleteDepartment}
                      disabled={selectedDepartment?.is_system || !newUserDepartment}
                    >
                      <Ionicons name="trash-outline" size={14} color={selectedDepartment?.is_system || !newUserDepartment ? '#9CA3AF' : '#DC2626'} />
                      <Text style={{ fontSize: 11, fontWeight: '700', color: selectedDepartment?.is_system || !newUserDepartment ? '#9CA3AF' : '#DC2626' }}>Delete</Text>
                    </TouchableOpacity>
                  </View>
                </View>

                {/* Department Dropdown Trigger */}
                <View ref={deptDropdownRef} style={{ position: 'relative', zIndex: 999999 }}>
                  <TouchableOpacity
                    onPress={() => {
                      setIsDeptDropdownOpen(!isDeptDropdownOpen);
                      if (isProgramHeadDropdownOpen) setIsProgramHeadDropdownOpen(false);
                    }}
                    style={{
                      height: 38,
                      borderRadius: 4,
                      borderWidth: 1,
                      borderColor: newUserErrors.department ? '#DC2626' : (isDeptDropdownOpen ? '#1E40AF' : '#E5E7EB'),
                      backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                      paddingHorizontal: 10,
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      cursor: 'pointer',
                    } as any}
                    activeOpacity={0.8}
                  >
                    <Text
                      style={{
                        fontSize: 13,
                        color: newUserDepartment ? Colors.textPrimary : '#94A3B8',
                        fontWeight: newUserDepartment ? '500' : '400',
                      }}
                      numberOfLines={1}
                    >
                      {newUserDepartment || 'Select Department...'}
                    </Text>
                    <Ionicons
                      name={isDeptDropdownOpen ? 'chevron-up' : 'chevron-down'}
                      size={15}
                      color={Colors.textSecondary}
                    />
                  </TouchableOpacity>

                  {/* Department Dropdown Menu */}
                  {isDeptDropdownOpen && (
                    <View
                      style={{
                        position: 'absolute',
                        top: 42,
                        left: 0,
                        right: 0,
                        backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: isDarkMode ? '#334155' : '#CBD5E1',
                        shadowColor: '#000',
                        shadowOffset: { width: 0, height: 8 },
                        shadowOpacity: 0.2,
                        shadowRadius: 16,
                        elevation: 30,
                        overflow: 'hidden',
                        zIndex: 9999999,
                      }}
                    >
                      <ScrollView
                        nestedScrollEnabled
                        showsVerticalScrollIndicator
                        style={{ maxHeight: 260 }}
                      >
                        {filteredDepts.map((d: any) => {
                          const isSelected = d.display_name === newUserDepartment;
                          const heads = d.program_heads || (d.id === selectedDepartment?.id ? departmentProgramHeads : []);
                          const hasHeads = heads.length > 0;

                          return (
                            <TouchableOpacity
                              key={d.id}
                              onPress={() => {
                                setNewUserDepartment(d.display_name);
                                setIsDeptDropdownOpen(false);
                                if (newUserErrors.department) {
                                  setNewUserErrors(prev => ({ ...prev, department: undefined }));
                                }
                              }}
                              style={{
                                paddingHorizontal: 12,
                                paddingVertical: 10,
                                backgroundColor: isSelected
                                  ? (isDarkMode ? '#334155' : '#EFF6FF')
                                  : 'transparent',
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                borderBottomWidth: 1,
                                borderBottomColor: isDarkMode ? '#334155' : '#F1F5F9',
                              }}
                              activeOpacity={0.7}
                            >
                              <Text
                                style={{
                                  fontSize: 13,
                                  fontWeight: isSelected ? '700' : '500',
                                  color: isSelected ? '#1E40AF' : Colors.textPrimary,
                                  flex: 1,
                                }}
                                numberOfLines={1}
                              >
                                {d.display_name}
                              </Text>

                              {hasHeads && (
                                <View
                                  style={{
                                    paddingHorizontal: 6,
                                    paddingVertical: 1.5,
                                    borderRadius: 10,
                                    backgroundColor: isSelected ? '#1E40AF' : '#EEF2FF',
                                    marginLeft: 8,
                                  }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 10,
                                      fontWeight: '800',
                                      color: isSelected ? '#FFFFFF' : '#4338CA',
                                    }}
                                  >
                                    {heads.length} {heads.length === 1 ? 'Head' : 'Heads'}
                                  </Text>
                                </View>
                              )}
                            </TouchableOpacity>
                          );
                        })}
                      </ScrollView>
                    </View>
                  )}
                </View>

                {newUserErrors.department && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4 }}>
                    <Ionicons name="alert-circle-outline" size={14} color="#DC2626" />
                    <Text style={{ fontSize: 12, color: '#DC2626', fontWeight: '500' }}>
                      {newUserErrors.department}
                    </Text>
                  </View>
                )}

                {addingDept && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 }}>
                    <TextInput
                      style={{ flex: 1, height: 34, borderWidth: 1, borderColor: '#3B82F6', borderRadius: 4, paddingHorizontal: 8, fontSize: 13, backgroundColor: '#EFF6FF' }}
                      placeholder="New department name..."
                      value={newDeptName}
                      onChangeText={setNewDeptName}
                      autoFocus
                    />
                    <TouchableOpacity
                      onPress={handleConfirmAddDept}
                      style={{ paddingHorizontal: 10, paddingVertical: 6, backgroundColor: '#1E40AF', borderRadius: 4 }}
                    >
                      <Text style={{ color: '#fff', fontSize: 12, fontWeight: 'bold' }}>Add</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => setAddingDept(false)}
                      style={{ paddingHorizontal: 10, paddingVertical: 6, backgroundColor: Colors.background, borderRadius: 4 }}
                    >
                      <Text style={{ color: Colors.textPrimary, fontSize: 12 }}>Cancel</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>

              {/* ── Right Column: Program Head ── */}
              <View style={[styles.formField, { position: 'relative', zIndex: isProgramHeadDropdownOpen ? 999999 : 5 }]}>
                {/* Header: Label + Add Prg.Head button */}
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', height: 24, marginBottom: 4 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={[styles.formLabel, { marginBottom: 0 }]} numberOfLines={1}>
                      Program Head
                    </Text>
                    {departmentProgramHeads.length > 0 && (
                      <View style={{ minWidth: 18, height: 18, paddingHorizontal: 5, borderRadius: 9, backgroundColor: '#EFF6FF', borderWidth: 1, borderColor: '#BFDBFE', justifyContent: 'center', alignItems: 'center' }}>
                        <Text style={{ fontSize: 10, fontWeight: '800', color: '#1E40AF' }}>
                          {departmentProgramHeads.length}
                        </Text>
                      </View>
                    )}
                  </View>
                  <TouchableOpacity
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 2,
                      borderRadius: 4,
                      backgroundColor: (!selectedDepartment || newUserRole === 'requestor') ? '#F3F4F6' : '#EFF6FF',
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 4,
                      borderWidth: 1,
                      borderColor: !selectedDepartment ? '#E5E7EB' : '#BFDBFE',
                      opacity: !selectedDepartment ? 0.5 : 1,
                      cursor: !selectedDepartment ? 'not-allowed' : 'pointer',
                    } as any}
                    onPress={() => {
                      handleOpenAddProgramHead();
                    }}
                    disabled={!selectedDepartment}
                  >
                    <Ionicons name="school-outline" size={13} color={!selectedDepartment ? '#9CA3AF' : '#1E40AF'} />
                    <Text style={{ fontSize: 11, fontWeight: '700', color: !selectedDepartment ? '#9CA3AF' : '#1E40AF' }}>
                      Add Prg.Head
                    </Text>
                  </TouchableOpacity>
                </View>

                {/* Program Head Dropdown Trigger */}
                <View
                  ref={programHeadDropdownRef}
                  style={{
                    position: 'relative',
                    zIndex: 999999,
                    cursor: !selectedDepartment ? 'not-allowed' : 'default',
                  } as any}
                >
                  <TouchableOpacity
                    onPress={() => {
                      if (!selectedDepartment) {
                        showToast('Please select a department first.', 'error');
                        return;
                      }
                      setIsProgramHeadDropdownOpen(!isProgramHeadDropdownOpen);
                      if (isDeptDropdownOpen) setIsDeptDropdownOpen(false);
                    }}
                    disabled={!selectedDepartment}
                    style={{
                      height: 38,
                      borderRadius: 4,
                      borderWidth: 1,
                      borderColor: isProgramHeadDropdownOpen ? '#1E40AF' : '#E5E7EB',
                      backgroundColor: !selectedDepartment
                        ? (isDarkMode ? '#0F172A' : '#F8FAFC')
                        : (isDarkMode ? '#1E293B' : '#FFFFFF'),
                      paddingHorizontal: 10,
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      opacity: !selectedDepartment ? 0.65 : 1,
                      cursor: !selectedDepartment ? 'not-allowed' : 'pointer',
                    } as any}
                    activeOpacity={0.8}
                  >
                    <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, overflow: 'hidden' }}>
                      {selectedProgramHead ? (
                        <>
                          <View
                            style={{
                              paddingHorizontal: 6,
                              paddingVertical: 1,
                              borderRadius: 4,
                              backgroundColor: getOrdinalBadgeStyle(selectedProgramHead.order_index).bg,
                              borderWidth: 1,
                              borderColor: getOrdinalBadgeStyle(selectedProgramHead.order_index).border,
                            }}
                          >
                            <Text style={{ fontSize: 9, fontWeight: '800', color: getOrdinalBadgeStyle(selectedProgramHead.order_index).text }}>
                              {getOrdinalLabel(selectedProgramHead.order_index).split(' ')[0]}
                            </Text>
                          </View>
                          <Text
                            style={{
                              fontSize: 13,
                              color: Colors.textPrimary,
                              fontWeight: '600',
                              flexShrink: 1,
                            }}
                            numberOfLines={1}
                          >
                            {selectedProgramHead.name} ({selectedProgramHead.program_name || selectedDepartment?.display_name})
                          </Text>
                        </>
                      ) : (
                        <Text
                          style={{
                            fontSize: 13,
                            color: '#94A3B8',
                            fontStyle: !selectedDepartment ? 'italic' : 'normal',
                          }}
                          numberOfLines={1}
                        >
                          {!selectedDepartment
                            ? 'Select Department first...'
                            : departmentProgramHeads.length > 0
                            ? `Select Program Head (${departmentProgramHeads.length} available)`
                            : 'No Program Head assigned (Optional)'}
                        </Text>
                      )}
                    </View>

                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                      {selectedProgramHead && (
                        <TouchableOpacity
                          onPress={(e: any) => {
                            e.stopPropagation?.();
                            setSelectedProgramHeadId(null);
                          }}
                          style={{ padding: 2 }}
                        >
                          <Ionicons name="close-circle" size={16} color="#94A3B8" />
                        </TouchableOpacity>
                      )}
                      <Ionicons
                        name={isProgramHeadDropdownOpen ? 'chevron-up' : 'chevron-down'}
                        size={15}
                        color={Colors.textSecondary}
                      />
                    </View>
                  </TouchableOpacity>

                  {/* Program Head Dropdown Menu */}
                  {isProgramHeadDropdownOpen && (
                    <View
                      style={{
                        position: 'absolute',
                        top: 42,
                        left: 0,
                        right: 0,
                        backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: isDarkMode ? '#334155' : '#CBD5E1',
                        shadowColor: '#000',
                        shadowOffset: { width: 0, height: 8 },
                        shadowOpacity: 0.22,
                        shadowRadius: 18,
                        elevation: 35,
                        overflow: 'hidden',
                        zIndex: 9999999,
                      }}
                    >
                      <ScrollView
                        nestedScrollEnabled
                        showsVerticalScrollIndicator
                        style={{ maxHeight: 280 }}
                      >
                        {departmentProgramHeads.length === 0 ? (
                          <View style={{ padding: 18, alignItems: 'center' }}>
                            <Ionicons name="school-outline" size={26} color="#94A3B8" style={{ marginBottom: 6 }} />
                            <Text style={{ fontSize: 12, color: Colors.textSecondary, fontStyle: 'italic', marginBottom: 10, textAlign: 'center' }}>
                              No program heads assigned yet for {selectedDepartment?.display_name || 'this department'}.
                            </Text>
                            <TouchableOpacity
                              onPress={() => {
                                setIsProgramHeadDropdownOpen(false);
                                handleOpenAddProgramHead();
                              }}
                              style={{
                                paddingHorizontal: 12,
                                paddingVertical: 6,
                                borderRadius: 6,
                                backgroundColor: '#1E40AF',
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                              }}
                            >
                              <Ionicons name="add" size={14} color="#FFFFFF" />
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#FFFFFF' }}>Add Program Head</Text>
                            </TouchableOpacity>
                          </View>
                        ) : (
                          <View>
                            {/* Option to clear / unselect */}
                            <TouchableOpacity
                              onPress={() => {
                                setSelectedProgramHeadId(null);
                                setIsProgramHeadDropdownOpen(false);
                              }}
                              style={{
                                paddingHorizontal: 12,
                                paddingVertical: 9,
                                borderBottomWidth: 1,
                                borderBottomColor: isDarkMode ? '#334155' : '#F1F5F9',
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                backgroundColor: selectedProgramHeadId === null ? (isDarkMode ? '#0F172A' : '#F8FAFC') : 'transparent',
                              }}
                            >
                              <Text style={{ fontSize: 12, color: Colors.textSecondary, fontStyle: 'italic' }}>
                                None (General Department Account)
                              </Text>
                              {selectedProgramHeadId === null && (
                                <Ionicons name="checkmark" size={14} color="#1E40AF" />
                              )}
                            </TouchableOpacity>

                            {departmentProgramHeads.map((ph: any, pIdx: number) => {
                              const badgeStyle = getOrdinalBadgeStyle(ph.order_index);
                              const ordinalLabel = ph.order_label || getOrdinalLabel(ph.order_index);
                              const isSelected = selectedProgramHeadId === ph.id;
                              const linkedUser = ph.user_id ? users.find((u: any) => Number(u.id) === Number(ph.user_id)) : null;
                              const isOccupied = !!linkedUser;

                              return (
                                <View
                                  key={ph.id || pIdx}
                                  style={{
                                    paddingHorizontal: 12,
                                    paddingVertical: 9,
                                    borderBottomWidth: 1,
                                    borderBottomColor: isDarkMode ? '#334155' : '#F1F5F9',
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    backgroundColor: isSelected ? (isDarkMode ? '#334155' : '#EFF6FF') : 'transparent',
                                    opacity: isOccupied ? 0.7 : 1,
                                    gap: 8,
                                  }}
                                >
                                  <TouchableOpacity
                                    disabled={isOccupied}
                                    onPress={() => {
                                      setSelectedProgramHeadId(ph.id);
                                      setIsProgramHeadDropdownOpen(false);
                                    }}
                                    style={{ flex: 1, cursor: isOccupied ? 'not-allowed' : 'pointer' } as any}
                                  >
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                      <View
                                        style={{
                                          paddingHorizontal: 6,
                                          paddingVertical: 1.5,
                                          borderRadius: 6,
                                          backgroundColor: badgeStyle.bg,
                                          borderWidth: 1,
                                          borderColor: badgeStyle.border,
                                        }}
                                      >
                                        <Text style={{ fontSize: 9, fontWeight: '800', color: badgeStyle.text }}>
                                          {ordinalLabel}
                                        </Text>
                                      </View>
                                      <Text style={{ fontSize: 12, fontWeight: '700', color: isSelected ? '#1E40AF' : Colors.textPrimary }}>
                                        {ph.program_name || selectedDepartment?.display_name}
                                      </Text>
                                      {isOccupied && (
                                        <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, backgroundColor: '#F1F5F9', borderWidth: 1, borderColor: '#CBD5E1' }}>
                                          <Text style={{ fontSize: 9, fontWeight: '700', color: '#64748B' }}>
                                            Assigned ({linkedUser.first_name} {linkedUser.last_name})
                                          </Text>
                                        </View>
                                      )}
                                    </View>
                                    {ph.name && (
                                      <Text style={{ fontSize: 11, color: isSelected ? '#1E40AF' : Colors.textSecondary, marginTop: 2, marginLeft: 2, fontWeight: '500' }}>
                                        {ph.name}
                                      </Text>
                                    )}
                                    {ph.email && (
                                      <Text style={{ fontSize: 10, color: '#94A3B8', marginTop: 1, marginLeft: 2 }}>
                                        {ph.email}
                                      </Text>
                                    )}
                                  </TouchableOpacity>

                                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                                    <TouchableOpacity
                                      onPress={(e: any) => {
                                        e.stopPropagation?.();
                                        setIsProgramHeadDropdownOpen(false);
                                        handleOpenEditProgramHead(ph);
                                      }}
                                      style={{
                                        padding: 5,
                                        borderRadius: 4,
                                        backgroundColor: isDarkMode ? '#334155' : '#F1F5F9',
                                      }}
                                      accessibilityLabel="Edit Program Head"
                                    >
                                      <Ionicons name="pencil-outline" size={13} color={Colors.textPrimary} />
                                    </TouchableOpacity>
                                    <TouchableOpacity
                                      onPress={(e: any) => {
                                        e.stopPropagation?.();
                                        setIsProgramHeadDropdownOpen(false);
                                        handleOpenDeleteProgramHead(ph);
                                      }}
                                      style={{
                                        padding: 5,
                                        borderRadius: 4,
                                        backgroundColor: '#FEE2E2',
                                      }}
                                      accessibilityLabel="Delete Program Head"
                                    >
                                      <Ionicons name="trash-outline" size={13} color="#DC2626" />
                                    </TouchableOpacity>
                                  </View>
                                </View>
                              );
                            })}

                            {/* Dropdown footer: Add Another Program Head */}
                            <TouchableOpacity
                              onPress={() => {
                                setIsProgramHeadDropdownOpen(false);
                                handleOpenAddProgramHead();
                              }}
                              style={{
                                paddingHorizontal: 12,
                                paddingVertical: 9,
                                backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC',
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: 6,
                              }}
                            >
                              <Ionicons name="add-circle-outline" size={14} color="#1E40AF" />
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#1E40AF' }}>
                                Add Another Program Head
                              </Text>
                            </TouchableOpacity>
                          </View>
                        )}
                      </ScrollView>
                    </View>
                  )}
                </View>
              </View>
            </View>
            <TouchableOpacity style={styles.createBtn} onPress={handleCreateAccount}>
              <Ionicons name="person-add-outline" size={16} color="#fff" />
              <Text style={styles.createBtnText}>Create Account</Text>
            </TouchableOpacity>
          </Card>

          {/* Department Logos Section */}
          <Card style={[styles.userCard, { marginBottom: Spacing.xl, position: 'relative', zIndex: 1 }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <Text style={styles.sectionHeader}>Department Logos</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <TouchableOpacity
                  onPress={() => handleDeptScrollBy(-260)}
                  disabled={!canScrollDeptLeft}
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 16,
                    backgroundColor: canScrollDeptLeft ? (isDarkMode ? '#334155' : '#F1F5F9') : (isDarkMode ? '#1E293B' : '#F8FAFC'),
                    borderWidth: 1,
                    borderColor: canScrollDeptLeft ? (isDarkMode ? '#475569' : '#CBD5E1') : 'transparent',
                    justifyContent: 'center',
                    alignItems: 'center',
                    opacity: canScrollDeptLeft ? 1 : 0.35,
                  }}
                  activeOpacity={0.7}
                >
                  <Ionicons name="chevron-back" size={18} color={isDarkMode ? '#E2E8F0' : '#334155'} />
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => handleDeptScrollBy(260)}
                  disabled={!canScrollDeptRight}
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 16,
                    backgroundColor: canScrollDeptRight ? (isDarkMode ? '#334155' : '#F1F5F9') : (isDarkMode ? '#1E293B' : '#F8FAFC'),
                    borderWidth: 1,
                    borderColor: canScrollDeptRight ? (isDarkMode ? '#475569' : '#CBD5E1') : 'transparent',
                    justifyContent: 'center',
                    alignItems: 'center',
                    opacity: canScrollDeptRight ? 1 : 0.35,
                  }}
                  activeOpacity={0.7}
                >
                  <Ionicons name="chevron-forward" size={18} color={isDarkMode ? '#E2E8F0' : '#334155'} />
                </TouchableOpacity>
              </View>
            </View>
            <Text style={{ color: Colors.textSecondary, marginBottom: 20 }}>
              Upload a logo for each department. Click and drag or use the arrows to browse.
            </Text>
            
            <ScrollView
              ref={deptLogosScrollRef}
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 18, paddingBottom: 6 }}
              style={Platform.OS === 'web' ? ({ userSelect: 'none', cursor: isDeptDragging ? 'grabbing' : 'grab' } as any) : undefined}
            >
              {departmentsList
                .filter(shouldShowLogoUploadTile)
                .map((dept: any) => {
                const logoUrl = getDeptLogo(dept.id);
                return (
                <View key={dept.id} style={{ width: 176, height: 174, backgroundColor: Colors.surface, borderRadius: 12, borderWidth: 1, borderColor: '#E5E7EB', overflow: 'hidden', shadowColor: '#0F172A', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.04, shadowRadius: 3, elevation: 1, userSelect: 'none' } as any}>
                  <TouchableOpacity 
                    style={{ height: 124, justifyContent: 'center', alignItems: 'center', backgroundColor: '#F3F4F6', userSelect: 'none' } as any}
                    onPress={() => handleUploadDeptLogo(dept.id)}
                    disabled={uploadingDeptId === dept.id}
                    activeOpacity={0.82}
                  >
                    {uploadingDeptId === dept.id ? (
                      <Text style={{ color: '#475569', fontSize: 13, fontWeight: '500' }}>Uploading...</Text>
                    ) : logoUrl ? (
                      <Image
                        source={{ uri: logoUrl }}
                        style={{ width: 92, height: 92, borderRadius: 46, pointerEvents: 'none' } as any}
                        resizeMode="contain"
                        onError={() => {
                          setBrokenDeptLogoIds(prev => {
                            const next = new Set(prev);
                            next.add(dept.id);
                            return next;
                          });
                        }}
                      />
                    ) : (
                      <View style={{ alignItems: 'center', pointerEvents: 'none' } as any}>
                        <Ionicons name="cloud-upload-outline" size={34} color="#A0AEC0" style={{ marginBottom: 10 }} />
                        <Text style={{ fontSize: 11, fontWeight: '500', color: '#A0AEC0' }}>Tap to upload</Text>
                      </View>
                    )}
                  </TouchableOpacity>
                  <View style={{ height: 50, justifyContent: 'center', paddingHorizontal: 14, borderTopWidth: 1, borderColor: '#E5E7EB', backgroundColor: Colors.surface, userSelect: 'none' } as any}>
                    <Text style={{ fontSize: 14, fontWeight: '500', color: Colors.textPrimary }} numberOfLines={1}>{dept.display_name}</Text>
                  </View>
                </View>
                );
              })}
            </ScrollView>
          </Card>

          <Card style={[styles.userCard, { position: 'relative', zIndex: 1 }]}>
            <View style={styles.userListHeader}>
              <Text style={styles.sectionHeader}>Institutional Accounts ({filteredUsers.length})</Text>
              <TextInput style={styles.searchInput} placeholder="Search by email..." value={userFilter} onChangeText={setUserFilter} />
            </View>
            {filteredUsers.map((u) => {
              const badge = getRoleBadgeDetails(u.role);
              const userPhotoUrl = u.photo_url && !brokenUserPhotoIds.has(String(u.id)) ? u.photo_url : null;
              const rowAvatarColors = getAvatarColors(`${u.first_name || ''} ${u.last_name || ''}`.trim() || u.email);
              return (
                <TouchableOpacity key={u.id} style={styles.userRow} onPress={() => handleOpenProfile(u)} activeOpacity={0.7}>
                  <View style={styles.userInfo}>
                    {userPhotoUrl ? (
                      <Image
                        source={{ uri: userPhotoUrl }}
                        style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: rowAvatarColors.bg }}
                        resizeMode="cover"
                        onError={() => setBrokenUserPhotoIds(prev => {
                          const next = new Set(prev);
                          next.add(String(u.id));
                          return next;
                        })}
                      />
                    ) : (
                      <View style={[styles.userAvatar, { backgroundColor: rowAvatarColors.bg }]}>
                        <Text style={[styles.userAvatarText, { color: rowAvatarColors.text }]}>
                          {u.first_name ? (u.first_name[0] + (u.last_name?.[0] || '')).toUpperCase() : u.email.substring(0, 2).toUpperCase()}
                        </Text>
                      </View>
                    )}
                    <View style={{ flex: 1 }}>
                      <Text style={styles.userEmail}>
                        {u.first_name ? `${u.first_name} ${u.last_name}` : u.email}
                      </Text>
                      <Text style={styles.userMeta}>
                        {u.department ? `${u.department} • ` : ''}{u.role ? getRoleBadgeDetails(u.role).label : ''} • {u.created_at}
                      </Text>
                    </View>
                  </View>
                  <View style={styles.userActions}>
                    <View style={[styles.roleBadge, { backgroundColor: badge.bgColor }]}>
                      <Text style={[styles.roleBadgeText, { color: badge.color }]}>{badge.label}</Text>
                    </View>
                    <TouchableOpacity style={styles.editBtn} onPress={(e: any) => { e.stopPropagation?.(); handleOpenProfile(u); }}>
                      <Ionicons name="pencil-outline" size={15} color={Colors.textSecondary} />
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.deleteBtn} onPress={(e: any) => { e.stopPropagation?.(); handleDeleteUser(u.id); }}>
                      <Ionicons name="trash-outline" size={15} color="#DC2626" />
                    </TouchableOpacity>
                  </View>
                </TouchableOpacity>
              );
            })}
          </Card>

          {/* Delete User Confirmation Modal */}
          <Modal
            visible={confirmDeleteUserId !== null}
            transparent
            animationType="fade"
            onRequestClose={() => setConfirmDeleteUserId(null)}
          >
            <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center' }}>
              <View style={{ backgroundColor: '#fff', borderRadius: 12, padding: 24, width: 340, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 16, elevation: 8 }}>
                <View style={{ alignItems: 'center', marginBottom: 16 }}>
                  <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: '#FEE2E2', alignItems: 'center', justifyContent: 'center', marginBottom: 12 }}>
                    <Ionicons name="trash-outline" size={24} color="#DC2626" />
                  </View>
                  <Text style={{ fontSize: 17, fontWeight: '700', color: Colors.textPrimary, marginBottom: 6 }}>Delete Account?</Text>
                  <Text style={{ fontSize: 13, color: Colors.textSecondary, textAlign: 'center' }}>
                    <Text>Are you sure you want to delete </Text>
                    <Text style={{ fontWeight: '600', color: Colors.textPrimary }}>{confirmDeleteUserEmail}</Text>
                    <Text>? This action cannot be undone.</Text>
                  </Text>
                </View>
                <View style={{ flexDirection: 'row', gap: 10 }}>
                  <TouchableOpacity
                    onPress={() => setConfirmDeleteUserId(null)}
                    style={{ flex: 1, paddingVertical: 10, borderRadius: 8, backgroundColor: Colors.background, alignItems: 'center' }}
                  >
                    <Text style={{ fontSize: 14, fontWeight: '600', color: Colors.textPrimary }}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={handleConfirmDeleteUser}
                    style={{ flex: 1, paddingVertical: 10, borderRadius: 8, backgroundColor: '#DC2626', alignItems: 'center' }}
                  >
                    <Text style={{ fontSize: 14, fontWeight: '600', color: '#fff' }}>Yes, Delete</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          </Modal>

          {/* ── Add Program Head Modal ── */}
          <Modal
            visible={isAddProgramHeadModalOpen}
            transparent
            animationType="fade"
            onRequestClose={() => !isSubmittingProgramHead && setIsAddProgramHeadModalOpen(false)}
          >
            <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
              <View style={{ backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderRadius: 14, padding: 22, width: '100%', maxWidth: 460, shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 20, elevation: 12 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <View style={{ width: 34, height: 34, borderRadius: 8, backgroundColor: '#EFF6FF', alignItems: 'center', justifyContent: 'center' }}>
                      <Ionicons name="school" size={18} color="#1E40AF" />
                    </View>
                    <View>
                      <Text style={{ fontSize: 16, fontWeight: '700', color: Colors.textPrimary }}>Add Program Head</Text>
                      <Text style={{ fontSize: 12, color: Colors.textSecondary }}>{selectedDepartment?.display_name || 'Department'}</Text>
                    </View>
                  </View>
                  <TouchableOpacity onPress={() => setIsAddProgramHeadModalOpen(false)} disabled={isSubmittingProgramHead}>
                    <Ionicons name="close" size={20} color={Colors.textSecondary} />
                  </TouchableOpacity>
                </View>

                {/* Form Fields */}
                <View style={{ gap: 12 }}>
                  {/* Hierarchy Order */}
                  <View>
                    <Text style={{ fontSize: 12, fontWeight: '600', color: Colors.textPrimary, marginBottom: 4 }}>
                      Hierarchy Order <Text style={{ color: '#DC2626' }}>*</Text>
                    </Text>
                    <select
                      value={phFormOrderIndex}
                      onChange={(e: any) => setPhFormOrderIndex(Number(e.target.value))}
                      style={{
                        height: 38,
                        fontSize: 13,
                        borderRadius: 6,
                        border: '1px solid #CBD5E1',
                        backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
                        color: isDarkMode ? '#F8FAFC' : '#0F172A',
                        paddingLeft: 10,
                        paddingRight: 10,
                        outline: 'none',
                        cursor: 'pointer',
                        width: '100%',
                        fontWeight: '600',
                      }}
                    >
                      {[1, 2, 3, 4, 5, 6, 7, 8].map((ord) => {
                        const isAssigned = assignedOrderIndices.has(ord);
                        const assignedHead = (selectedDepartment?.program_heads || departmentProgramHeads || []).find((h: any) => Number(h.order_index) === ord);
                        const label = getOrdinalLabel(ord);
                        return (
                          <option
                            key={ord}
                            value={ord}
                            disabled={isAssigned}
                            style={{
                              color: isAssigned ? '#94A3B8' : (isDarkMode ? '#F8FAFC' : '#0F172A'),
                              backgroundColor: isAssigned ? (isDarkMode ? '#1E293B' : '#F1F5F9') : undefined,
                            }}
                          >
                            {label}{isAssigned ? ` (Already assigned${assignedHead?.name ? `: ${assignedHead.name}` : ''})` : ''}
                          </option>
                        );
                      })}
                    </select>
                  </View>

                  {/* Name */}
                  <View>
                    <Text style={{ fontSize: 12, fontWeight: '600', color: Colors.textPrimary, marginBottom: 4 }}>
                      Program Head Name <Text style={{ color: '#DC2626' }}>*</Text>
                    </Text>
                    <TextInput
                      style={{
                        height: 38,
                        borderWidth: 1,
                        borderColor: phFormErrors.name ? '#DC2626' : '#CBD5E1',
                        borderRadius: 6,
                        paddingHorizontal: 10,
                        fontSize: 13,
                        backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
                        color: Colors.textPrimary,
                      }}
                      placeholder="e.g. Dr. John Doe, MIT"
                      placeholderTextColor="#94A3B8"
                      value={phFormName}
                      onChangeText={(t) => {
                        setPhFormName(t);
                        if (phFormErrors.name) setPhFormErrors({});
                      }}
                    />
                    {phFormErrors.name && (
                      <Text style={{ fontSize: 11, color: '#DC2626', marginTop: 3 }}>{phFormErrors.name}</Text>
                    )}
                  </View>

                  {/* Assigned Program / Major */}
                  <View>
                    <Text style={{ fontSize: 12, fontWeight: '600', color: Colors.textPrimary, marginBottom: 4 }}>
                      Assigned Program / Major <Text style={{ color: '#DC2626' }}>*</Text>
                    </Text>
                    <TextInput
                      style={{
                        height: 38,
                        borderWidth: 1,
                        borderColor: phFormErrors.program_name ? '#DC2626' : '#CBD5E1',
                        borderRadius: 6,
                        paddingHorizontal: 10,
                        fontSize: 13,
                        backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
                        color: Colors.textPrimary,
                      }}
                      placeholder="e.g. BS Information Technology, BS Computer Science"
                      placeholderTextColor="#94A3B8"
                      value={phFormProgramName}
                      onChangeText={(t) => {
                        setPhFormProgramName(t);
                        if (phFormErrors.program_name) {
                          setPhFormErrors((prev) => {
                            const next = { ...prev };
                            delete next.program_name;
                            return next;
                          });
                        }
                      }}
                    />
                    {phFormErrors.program_name && (
                      <Text style={{ fontSize: 11, color: '#DC2626', marginTop: 3 }}>{phFormErrors.program_name}</Text>
                    )}
                  </View>

                  {/* Email & Phone */}
                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 12, fontWeight: '600', color: Colors.textPrimary, marginBottom: 4 }}>
                        Email (Optional)
                      </Text>
                      <TextInput
                        style={{
                          height: 38,
                          borderWidth: 1,
                          borderColor: '#CBD5E1',
                          borderRadius: 6,
                          paddingHorizontal: 10,
                          fontSize: 13,
                          backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
                          color: Colors.textPrimary,
                        }}
                        placeholder="head@jmc.edu.ph"
                        placeholderTextColor="#94A3B8"
                        keyboardType="email-address"
                        autoCapitalize="none"
                        value={phFormEmail}
                        onChangeText={setPhFormEmail}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 12, fontWeight: '600', color: Colors.textPrimary, marginBottom: 4 }}>
                        Phone (Optional)
                      </Text>
                      <TextInput
                        style={{
                          height: 38,
                          borderWidth: 1,
                          borderColor: '#CBD5E1',
                          borderRadius: 6,
                          paddingHorizontal: 10,
                          fontSize: 13,
                          backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
                          color: Colors.textPrimary,
                        }}
                        placeholder="+63 9XX XXX XXXX"
                        placeholderTextColor="#94A3B8"
                        value={phFormPhone}
                        onChangeText={setPhFormPhone}
                      />
                    </View>
                  </View>
                </View>

                {/* Footer Buttons */}
                <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 20, paddingTop: 14, borderTopWidth: 1, borderTopColor: isDarkMode ? '#334155' : '#E2E8F0' }}>
                  <TouchableOpacity
                    onPress={() => setIsAddProgramHeadModalOpen(false)}
                    disabled={isSubmittingProgramHead}
                    style={{ paddingVertical: 8, paddingHorizontal: 14, borderRadius: 6, backgroundColor: isDarkMode ? '#334155' : '#F1F5F9' }}
                  >
                    <Text style={{ fontSize: 13, fontWeight: '600', color: Colors.textPrimary }}>Cancel</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={handleSaveProgramHead}
                    disabled={isSubmittingProgramHead}
                    style={{ paddingVertical: 8, paddingHorizontal: 18, borderRadius: 6, backgroundColor: '#1E40AF', opacity: isSubmittingProgramHead ? 0.7 : 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}
                  >
                    {isSubmittingProgramHead && <ActivityIndicator size="small" color="#FFFFFF" />}
                    <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF' }}>Save Program Head</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          </Modal>

          {/* ── Edit Program Head Modal ── */}
          <Modal
            visible={isEditProgramHeadModalOpen}
            transparent
            animationType="fade"
            onRequestClose={() => !isSubmittingProgramHead && setIsEditProgramHeadModalOpen(false)}
          >
            <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
              <View style={{ backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderRadius: 14, padding: 22, width: '100%', maxWidth: 460, shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 20, elevation: 12 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <View style={{ width: 34, height: 34, borderRadius: 8, backgroundColor: '#EFF6FF', alignItems: 'center', justifyContent: 'center' }}>
                      <Ionicons name="create" size={18} color="#1E40AF" />
                    </View>
                    <View>
                      <Text style={{ fontSize: 16, fontWeight: '700', color: Colors.textPrimary }}>Edit Program Head</Text>
                      <Text style={{ fontSize: 12, color: Colors.textSecondary }}>{selectedDepartment?.display_name || 'Department'}</Text>
                    </View>
                  </View>
                  <TouchableOpacity onPress={() => setIsEditProgramHeadModalOpen(false)} disabled={isSubmittingProgramHead}>
                    <Ionicons name="close" size={20} color={Colors.textSecondary} />
                  </TouchableOpacity>
                </View>

                {/* Form Fields */}
                <View style={{ gap: 12 }}>
                  {/* Hierarchy Order */}
                  <View>
                    <Text style={{ fontSize: 12, fontWeight: '600', color: Colors.textPrimary, marginBottom: 4 }}>
                      Hierarchy Order <Text style={{ color: '#DC2626' }}>*</Text>
                    </Text>
                    <select
                      value={phFormOrderIndex}
                      onChange={(e: any) => setPhFormOrderIndex(Number(e.target.value))}
                      style={{
                        height: 38,
                        fontSize: 13,
                        borderRadius: 6,
                        border: '1px solid #CBD5E1',
                        backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
                        color: isDarkMode ? '#F8FAFC' : '#0F172A',
                        paddingLeft: 10,
                        paddingRight: 10,
                        outline: 'none',
                        cursor: 'pointer',
                        width: '100%',
                        fontWeight: '600',
                      }}
                    >
                      {[1, 2, 3, 4, 5, 6, 7, 8].map((ord) => {
                        const isCurrent = editingProgramHead && Number(editingProgramHead.order_index) === ord;
                        const isAssigned = assignedOrderIndices.has(ord) && !isCurrent;
                        const assignedHead = (selectedDepartment?.program_heads || departmentProgramHeads || []).find((h: any) => Number(h.order_index) === ord);
                        const label = getOrdinalLabel(ord);
                        return (
                          <option
                            key={ord}
                            value={ord}
                            disabled={isAssigned}
                            style={{
                              color: isAssigned ? '#94A3B8' : (isDarkMode ? '#F8FAFC' : '#0F172A'),
                              backgroundColor: isAssigned ? (isDarkMode ? '#1E293B' : '#F1F5F9') : undefined,
                            }}
                          >
                            {label}{isAssigned ? ` (Already assigned${assignedHead?.name ? `: ${assignedHead.name}` : ''})` : ''}
                          </option>
                        );
                      })}
                    </select>
                  </View>

                  {/* Name */}
                  <View>
                    <Text style={{ fontSize: 12, fontWeight: '600', color: Colors.textPrimary, marginBottom: 4 }}>
                      Program Head Name <Text style={{ color: '#DC2626' }}>*</Text>
                    </Text>
                    <TextInput
                      style={{
                        height: 38,
                        borderWidth: 1,
                        borderColor: phFormErrors.name ? '#DC2626' : '#CBD5E1',
                        borderRadius: 6,
                        paddingHorizontal: 10,
                        fontSize: 13,
                        backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
                        color: Colors.textPrimary,
                      }}
                      placeholder="e.g. Dr. John Doe, MIT"
                      placeholderTextColor="#94A3B8"
                      value={phFormName}
                      onChangeText={(t) => {
                        setPhFormName(t);
                        if (phFormErrors.name) setPhFormErrors({});
                      }}
                    />
                    {phFormErrors.name && (
                      <Text style={{ fontSize: 11, color: '#DC2626', marginTop: 3 }}>{phFormErrors.name}</Text>
                    )}
                  </View>

                  {/* Assigned Program / Major */}
                  <View>
                    <Text style={{ fontSize: 12, fontWeight: '600', color: Colors.textPrimary, marginBottom: 4 }}>
                      Assigned Program / Major <Text style={{ color: '#DC2626' }}>*</Text>
                    </Text>
                    <TextInput
                      style={{
                        height: 38,
                        borderWidth: 1,
                        borderColor: phFormErrors.program_name ? '#DC2626' : '#CBD5E1',
                        borderRadius: 6,
                        paddingHorizontal: 10,
                        fontSize: 13,
                        backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
                        color: Colors.textPrimary,
                      }}
                      placeholder="e.g. BS Information Technology, BS Computer Science"
                      placeholderTextColor="#94A3B8"
                      value={phFormProgramName}
                      onChangeText={(t) => {
                        setPhFormProgramName(t);
                        if (phFormErrors.program_name) {
                          setPhFormErrors((prev) => {
                            const next = { ...prev };
                            delete next.program_name;
                            return next;
                          });
                        }
                      }}
                    />
                    {phFormErrors.program_name && (
                      <Text style={{ fontSize: 11, color: '#DC2626', marginTop: 3 }}>{phFormErrors.program_name}</Text>
                    )}
                  </View>

                  {/* Email & Phone */}
                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 12, fontWeight: '600', color: Colors.textPrimary, marginBottom: 4 }}>
                        Email (Optional)
                      </Text>
                      <TextInput
                        style={{
                          height: 38,
                          borderWidth: 1,
                          borderColor: '#CBD5E1',
                          borderRadius: 6,
                          paddingHorizontal: 10,
                          fontSize: 13,
                          backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
                          color: Colors.textPrimary,
                        }}
                        placeholder="head@jmc.edu.ph"
                        placeholderTextColor="#94A3B8"
                        keyboardType="email-address"
                        autoCapitalize="none"
                        value={phFormEmail}
                        onChangeText={setPhFormEmail}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 12, fontWeight: '600', color: Colors.textPrimary, marginBottom: 5 }}>
                        Phone (Optional)
                      </Text>
                      <TextInput
                        style={{
                          height: 38,
                          borderWidth: 1,
                          borderColor: '#CBD5E1',
                          borderRadius: 6,
                          paddingHorizontal: 10,
                          fontSize: 13,
                          backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
                          color: Colors.textPrimary,
                        }}
                        placeholder="+63 9XX XXX XXXX"
                        placeholderTextColor="#94A3B8"
                        value={phFormPhone}
                        onChangeText={setPhFormPhone}
                      />
                    </View>
                  </View>

                  {/* Active Toggle */}
                  <TouchableOpacity
                    onPress={() => setPhFormIsActive(!phFormIsActive)}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 }}
                  >
                    <View style={{ width: 18, height: 18, borderRadius: 4, borderWidth: 1.5, borderColor: phFormIsActive ? '#1E40AF' : '#CBD5E1', backgroundColor: phFormIsActive ? '#1E40AF' : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                      {phFormIsActive && <Ionicons name="checkmark" size={14} color="#FFFFFF" />}
                    </View>
                    <Text style={{ fontSize: 13, color: Colors.textPrimary, fontWeight: '500' }}>
                      Active Status (Checked = Active, Unchecked = Inactive)
                    </Text>
                  </TouchableOpacity>
                </View>

                {/* Footer Buttons */}
                <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 20, paddingTop: 14, borderTopWidth: 1, borderTopColor: isDarkMode ? '#334155' : '#E2E8F0' }}>
                  <TouchableOpacity
                    onPress={() => setIsEditProgramHeadModalOpen(false)}
                    disabled={isSubmittingProgramHead}
                    style={{ paddingVertical: 8, paddingHorizontal: 14, borderRadius: 6, backgroundColor: isDarkMode ? '#334155' : '#F1F5F9' }}
                  >
                    <Text style={{ fontSize: 13, fontWeight: '600', color: Colors.textPrimary }}>Cancel</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={handleUpdateProgramHead}
                    disabled={isSubmittingProgramHead}
                    style={{ paddingVertical: 8, paddingHorizontal: 18, borderRadius: 6, backgroundColor: '#1E40AF', opacity: isSubmittingProgramHead ? 0.7 : 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}
                  >
                    {isSubmittingProgramHead && <ActivityIndicator size="small" color="#FFFFFF" />}
                    <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF' }}>Update Program Head</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          </Modal>

          {/* ── Delete Program Head Modal ── */}
          <Modal
            visible={isDeleteProgramHeadModalOpen}
            transparent
            animationType="fade"
            onRequestClose={() => !isSubmittingProgramHead && setIsDeleteProgramHeadModalOpen(false)}
          >
            <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
              <View style={{ backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderRadius: 12, padding: 22, width: '100%', maxWidth: 360, shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 20, elevation: 12 }}>
                <View style={{ alignItems: 'center', marginBottom: 16 }}>
                  <View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: '#FEE2E2', alignItems: 'center', justifyContent: 'center', marginBottom: 12 }}>
                    <Ionicons name="trash-outline" size={24} color="#DC2626" />
                  </View>
                  <Text style={{ fontSize: 16, fontWeight: '700', color: Colors.textPrimary, marginBottom: 6 }}>Remove Program Head?</Text>
                  <Text style={{ fontSize: 13, color: Colors.textSecondary, textAlign: 'center' }}>
                    <Text>Are you sure you want to remove </Text>
                    <Text style={{ fontWeight: '700', color: Colors.textPrimary }}>{deletingProgramHead?.name}</Text>
                    <Text> as </Text>
                    <Text style={{ fontWeight: '600', color: '#1E40AF' }}>{deletingProgramHead?.order_label || getOrdinalLabel(deletingProgramHead?.order_index || 1)}</Text>
                    <Text> from {selectedDepartment?.display_name || 'this department'}?</Text>
                  </Text>
                </View>
                <View style={{ flexDirection: 'row', gap: 10 }}>
                  <TouchableOpacity
                    onPress={() => setIsDeleteProgramHeadModalOpen(false)}
                    disabled={isSubmittingProgramHead}
                    style={{ flex: 1, paddingVertical: 9, borderRadius: 6, backgroundColor: isDarkMode ? '#334155' : Colors.background, alignItems: 'center' }}
                  >
                    <Text style={{ fontSize: 13, fontWeight: '600', color: Colors.textPrimary }}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={handleConfirmDeleteProgramHead}
                    disabled={isSubmittingProgramHead}
                    style={{ flex: 1, paddingVertical: 9, borderRadius: 6, backgroundColor: '#DC2626', alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 6 }}
                  >
                    {isSubmittingProgramHead && <ActivityIndicator size="small" color="#FFFFFF" />}
                    <Text style={{ fontSize: 13, fontWeight: '600', color: '#FFFFFF' }}>Yes, Remove</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          </Modal>

          {/* ── Bulk CSV Import Modal ── */}
          <Modal
            visible={isCsvModalOpen}
            transparent
            animationType="fade"
            onRequestClose={() => setIsCsvModalOpen(false)}
          >
            <View style={styles.profileModalOverlay}>
              <View
                style={{
                  backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                  borderRadius: 16,
                  width: width > 900 ? 820 : width > 600 ? '92%' : '95%',
                  maxHeight: '90%',
                  shadowColor: '#000',
                  shadowOpacity: 0.25,
                  shadowRadius: 24,
                  elevation: 16,
                  display: 'flex',
                  flexDirection: 'column',
                  overflow: 'hidden',
                }}
              >
                {/* Header */}
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    paddingHorizontal: 20,
                    paddingVertical: 16,
                    borderBottomWidth: 1,
                    borderBottomColor: isDarkMode ? '#334155' : '#E2E8F0',
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <View
                      style={{
                        width: 36,
                        height: 36,
                        borderRadius: 8,
                        backgroundColor: isDarkMode ? 'rgba(59, 130, 246, 0.2)' : '#EFF6FF',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Ionicons name="people-outline" size={20} color="#2563EB" />
                    </View>
                    <View>
                      <Text style={{ fontSize: 16, fontWeight: '700', color: isDarkMode ? '#F8FAFC' : '#0F172A' }}>
                        Bulk Institutional Account Import
                      </Text>
                      <Text style={{ fontSize: 12, color: isDarkMode ? '#94A3B8' : '#64748B' }}>
                        Upload a .csv file to register multiple institutional users at once
                      </Text>
                    </View>
                  </View>
                  <TouchableOpacity
                    onPress={() => setIsCsvModalOpen(false)}
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: 16,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: isDarkMode ? '#334155' : '#F1F5F9',
                    }}
                  >
                    <Ionicons name="close" size={18} color={isDarkMode ? '#94A3B8' : '#64748B'} />
                  </TouchableOpacity>
                </View>

                {/* Content */}
                <ScrollView
                  style={{ paddingHorizontal: 20, paddingVertical: 16 }}
                  contentContainerStyle={{ gap: 16 }}
                  showsVerticalScrollIndicator={true}
                >
                  {/* File Upload / Dropzone */}
                  <TouchableOpacity
                    onPress={handleSelectCsvFile}
                    activeOpacity={0.8}
                    style={{
                      borderWidth: 2,
                      borderStyle: 'dashed',
                      borderColor: csvFileName ? '#2563EB' : isDarkMode ? '#475569' : '#CBD5E1',
                      borderRadius: 12,
                      padding: 24,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: csvFileName
                        ? isDarkMode ? 'rgba(37, 99, 235, 0.1)' : '#EFF6FF'
                        : isDarkMode ? '#0F172A' : '#F8FAFC',
                    }}
                  >
                    <Ionicons
                      name={csvFileName ? "document-text" : "cloud-upload-outline"}
                      size={40}
                      color={csvFileName ? '#2563EB' : isDarkMode ? '#64748B' : '#94A3B8'}
                    />
                    <Text
                      style={{
                        fontSize: 14,
                        fontWeight: '600',
                        color: isDarkMode ? '#F1F5F9' : '#1E293B',
                        marginTop: 10,
                      }}
                    >
                      {csvFileName ? csvFileName : 'Click to select or drop .csv file'}
                    </Text>
                    <Text style={{ fontSize: 12, color: isDarkMode ? '#94A3B8' : '#64748B', marginTop: 4 }}>
                      {csvFileName
                        ? `${csvParsedRows.length} total rows parsed. Click to select another file.`
                        : 'Supported columns: first_name, last_name, email, password, role, department, position'}
                    </Text>
                  </TouchableOpacity>

                  {/* Template download helper */}
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: 12,
                      borderRadius: 8,
                      backgroundColor: isDarkMode ? '#0F172A' : '#F1F5F9',
                      borderWidth: 1,
                      borderColor: isDarkMode ? '#334155' : '#E2E8F0',
                      flexWrap: 'wrap',
                      gap: 10,
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1, minWidth: 260 }}>
                      <Ionicons name="information-circle-outline" size={18} color="#2563EB" />
                      <Text style={{ fontSize: 12, color: isDarkMode ? '#CBD5E1' : '#475569', flex: 1 }}>
                        Need the pre-formatted structure? Download the official template with institutional header.
                      </Text>
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <TouchableOpacity
                        onPress={handleDownloadExcelTemplate}
                        disabled={isDownloadingExcelTemplate}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 6,
                          paddingHorizontal: 12,
                          paddingVertical: 6,
                          borderRadius: 6,
                          backgroundColor: '#15803D',
                          opacity: isDownloadingExcelTemplate ? 0.7 : 1,
                        }}
                      >
                        {isDownloadingExcelTemplate ? (
                          <ActivityIndicator size="small" color="#fff" />
                        ) : (
                          <Ionicons name="document-text-outline" size={14} color="#fff" />
                        )}
                        <Text style={{ fontSize: 11, fontWeight: '700', color: '#fff' }}>
                          {isDownloadingExcelTemplate ? 'Downloading...' : 'Excel (.xlsx)'}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </View>

                  {/* Preview Section */}
                  {csvParsedRows.length > 0 && (
                    <View style={{ gap: 10 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                        <Text style={{ fontSize: 13, fontWeight: '700', color: isDarkMode ? '#F1F5F9' : '#1E293B' }}>
                          Preview Accounts ({csvParsedRows.length})
                        </Text>
                        <View style={{ flexDirection: 'row', gap: 8 }}>
                          <View
                            style={{
                              paddingHorizontal: 8,
                              paddingVertical: 3,
                              borderRadius: 4,
                              backgroundColor: '#DCFCE7',
                            }}
                          >
                            <Text style={{ fontSize: 11, fontWeight: '600', color: '#166534' }}>
                              ● {csvParsedRows.filter(r => r.isValid).length} Ready
                            </Text>
                          </View>
                          {csvParsedRows.filter(r => !r.isValid).length > 0 && (
                            <View
                              style={{
                                paddingHorizontal: 8,
                                paddingVertical: 3,
                                borderRadius: 4,
                                backgroundColor: '#FEE2E2',
                              }}
                            >
                              <Text style={{ fontSize: 11, fontWeight: '600', color: '#991B1B' }}>
                                ▲ {csvParsedRows.filter(r => !r.isValid).length} Invalid
                              </Text>
                            </View>
                          )}
                        </View>
                      </View>

                      {/* Scrollable Preview Table */}
                      <ScrollView horizontal showsHorizontalScrollIndicator={true} style={{ borderWidth: 1, borderColor: isDarkMode ? '#334155' : '#E2E8F0', borderRadius: 8 }}>
                        <View style={{ minWidth: 830 }}>
                          {/* Table Header */}
                          <View
                            style={{
                              flexDirection: 'row',
                              backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC',
                              paddingVertical: 10,
                              paddingHorizontal: 12,
                              borderBottomWidth: 1,
                              borderBottomColor: isDarkMode ? '#334155' : '#E2E8F0',
                            }}
                          >
                            <Text style={{ width: 90, fontSize: 11, fontWeight: '700', color: isDarkMode ? '#94A3B8' : '#64748B' }}>STATUS</Text>
                            <Text style={{ width: 120, fontSize: 11, fontWeight: '700', color: isDarkMode ? '#94A3B8' : '#64748B' }}>FIRST NAME</Text>
                            <Text style={{ width: 120, fontSize: 11, fontWeight: '700', color: isDarkMode ? '#94A3B8' : '#64748B' }}>LAST NAME</Text>
                            <Text style={{ width: 190, fontSize: 11, fontWeight: '700', color: isDarkMode ? '#94A3B8' : '#64748B' }}>EMAIL</Text>
                            <Text style={{ width: 110, fontSize: 11, fontWeight: '700', color: isDarkMode ? '#94A3B8' : '#64748B' }}>ROLE</Text>
                            <Text style={{ width: 200, fontSize: 11, fontWeight: '700', color: isDarkMode ? '#94A3B8' : '#64748B' }}>DEPARTMENT</Text>
                          </View>

                          {/* Table Body */}
                          {csvParsedRows.map((row, idx) => (
                            <View
                              key={idx}
                              style={{
                                flexDirection: 'row',
                                paddingVertical: 10,
                                paddingHorizontal: 12,
                                borderBottomWidth: idx === csvParsedRows.length - 1 ? 0 : 1,
                                borderBottomColor: isDarkMode ? '#1E293B' : '#F1F5F9',
                                backgroundColor: isDarkMode
                                  ? (idx % 2 === 0 ? '#1E293B' : '#0F172A')
                                  : (idx % 2 === 0 ? '#FFFFFF' : '#F8FAFC'),
                              }}
                            >
                              <View style={{ width: 90 }}>
                                {row.isValid ? (
                                  <Text style={{ fontSize: 11, fontWeight: '600', color: '#16A34A' }}>● Ready</Text>
                                ) : (
                                  <Text style={{ fontSize: 11, fontWeight: '600', color: '#DC2626' }} numberOfLines={1}>
                                    ▲ {row.errorMsg || 'Invalid'}
                                  </Text>
                                )}
                              </View>
                              <Text style={{ width: 120, fontSize: 12, color: isDarkMode ? '#E2E8F0' : '#1E293B' }} numberOfLines={1}>
                                {row.first_name || '—'}
                              </Text>
                              <Text style={{ width: 120, fontSize: 12, color: isDarkMode ? '#E2E8F0' : '#1E293B' }} numberOfLines={1}>
                                {row.last_name || '—'}
                              </Text>
                              <Text style={{ width: 190, fontSize: 12, color: isDarkMode ? '#93C5FD' : '#2563EB' }} numberOfLines={1}>
                                {row.email || '—'}
                              </Text>
                              <Text style={{ width: 110, fontSize: 12, color: isDarkMode ? '#E2E8F0' : '#1E293B' }} numberOfLines={1}>
                                {row.role || 'requestor'}
                              </Text>
                              <Text style={{ width: 200, fontSize: 12, color: isDarkMode ? '#CBD5E1' : '#475569' }} numberOfLines={1}>
                                {row.department || '—'}
                              </Text>
                            </View>
                          ))}
                        </View>
                      </ScrollView>
                    </View>
                  )}
                </ScrollView>

                {/* Footer */}
                <View
                  style={{
                    flexDirection: 'row',
                    justifyContent: 'flex-end',
                    gap: 12,
                    paddingHorizontal: 20,
                    paddingVertical: 14,
                    borderTopWidth: 1,
                    borderTopColor: isDarkMode ? '#334155' : '#E2E8F0',
                    backgroundColor: isDarkMode ? '#0F172A' : '#F8FAFC',
                  }}
                >
                  <TouchableOpacity
                    onPress={() => {
                      setIsCsvModalOpen(false);
                      setCsvParsedRows([]);
                      setCsvFileName('');
                    }}
                    disabled={isImportingCsv}
                    style={{
                      paddingHorizontal: 16,
                      paddingVertical: 10,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: isDarkMode ? '#475569' : '#CBD5E1',
                      backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                    }}
                  >
                    <Text style={{ fontSize: 13, fontWeight: '600', color: isDarkMode ? '#CBD5E1' : '#475569' }}>
                      Cancel
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={handleConfirmCsvImport}
                    disabled={isImportingCsv || csvParsedRows.filter(r => r.isValid).length === 0}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 8,
                      paddingHorizontal: 20,
                      paddingVertical: 10,
                      borderRadius: 8,
                      backgroundColor:
                        csvParsedRows.filter(r => r.isValid).length === 0 || isImportingCsv
                          ? isDarkMode ? '#334155' : '#94A3B8'
                          : '#1E3A8A',
                    }}
                  >
                    {isImportingCsv && <ActivityIndicator size="small" color="#FFFFFF" />}
                    <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF' }}>
                      {isImportingCsv
                        ? 'Importing...'
                        : `Import ${csvParsedRows.filter(r => r.isValid).length} Accounts`}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          </Modal>

          {/* ── Profile Settings Modal (Wide Layout, No Scroll) ── */}
          <Modal
            visible={selectedUser !== null}
            transparent
            animationType="fade"
            onRequestClose={handleCloseProfile}
          >
            <View style={styles.profileModalOverlay}>
              <View style={[styles.wideModalCard, { width: width > 900 ? 860 : width > 600 ? '92%' : '94%', maxHeight: width > 600 ? '88%' : '90%' }]}>
                {/* ── Header ── */}
                {(() => {
                  const isSelectedCurrentAuthUser = Boolean(
                    selectedUser && user && (String(selectedUser.id) === String(user.id) || selectedUser.email === user.email)
                  );
                  const candidateModalPhoto = (isSelectedCurrentAuthUser && (user?.photo_url || profilePhotoUrl))
                    ? (user?.photo_url || profilePhotoUrl)
                    : selectedUser?.photo_url;
                  const modalPhotoUrl = candidateModalPhoto && selectedUser && !brokenUserPhotoIds.has(String(selectedUser.id))
                    ? resolveImageUrl(candidateModalPhoto)
                    : null;
                  const badgeDetails = selectedUser ? getRoleBadgeDetails(selectedUser.role) : null;
                  const fallbackBg = badgeDetails?.bgColor || Colors.background;
                  const fallbackColor = badgeDetails?.color || Colors.textPrimary;

                  return (
                    <View style={styles.wideModalHeader}>
                      <View style={[styles.wideModalAvatar, { backgroundColor: fallbackBg }]}>
                        {modalPhotoUrl ? (
                          <Image
                            source={{ uri: modalPhotoUrl }}
                            style={{ width: 44, height: 44, borderRadius: 22 }}
                            resizeMode="cover"
                            onError={() => {
                              if (selectedUser?.id) {
                                setBrokenUserPhotoIds(prev => {
                                  const next = new Set(prev);
                                  next.add(String(selectedUser.id));
                                  return next;
                                });
                              }
                            }}
                          />
                        ) : (
                          <Text style={[styles.wideModalAvatarText, { color: fallbackColor }]}>
                            {selectedUser
                              ? (selectedUser.first_name
                                ? (selectedUser.first_name[0] + (selectedUser.last_name?.[0] || '')).toUpperCase()
                                : selectedUser.email.substring(0, 2).toUpperCase())
                              : '?'}
                          </Text>
                        )}
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.wideModalTitle}>
                          {selectedUser?.first_name ? `${selectedUser.first_name} ${selectedUser.last_name}` : selectedUser?.email}
                        </Text>
                        <Text style={styles.wideModalSubtitle}>
                          {selectedUser ? getRoleBadgeDetails(selectedUser.role).label : ''} &nbsp;•&nbsp; ID: {selectedUser?.employee_id || 'N/A'}
                        </Text>
                      </View>
                      <TouchableOpacity onPress={handleCloseProfile} style={styles.wideModalCloseBtn}>
                        <Ionicons name="close" size={20} color="#fff" />
                      </TouchableOpacity>
                    </View>
                  );
                })()}

                {/* ── Two-Column Body (Scrollable) ── */}
                <ScrollView
                  style={{ flex: 1 }}
                  contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 18, paddingBottom: 16 }}
                  showsVerticalScrollIndicator={true}
                >
                  <View style={[styles.wideModalBody, width <= 600 && { flexDirection: 'column' }]}>
                    {/* ── LEFT COLUMN ── */}
                    <View style={[styles.wideModalColumn, width <= 600 && { borderRightWidth: 0, paddingRight: 0 }]}>
                      {/* Personal Information */}
                      <View style={styles.wideModalSection}>
                        <Text style={styles.wideSectionTitle}>Personal Information</Text>
                        <View style={styles.wideFieldRow}>
                          <View style={styles.wideFieldHalf}>
                            <Text style={[styles.wideFieldLabel, profileErrors.firstName && { color: '#DC2626' }]}>First Name</Text>
                            <TextInput
                              style={[
                                styles.wideFieldInput,
                                profileErrors.firstName && { borderColor: '#DC2626', borderWidth: 1.5 }
                              ]}
                              value={profileFirstName}
                              onChangeText={(val) => {
                                setProfileFirstName(val);
                                if (profileErrors.firstName) setProfileErrors(prev => ({ ...prev, firstName: undefined }));
                              }}
                              placeholder="First name"
                            />
                            {profileErrors.firstName && (
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                <Ionicons name="alert-circle-outline" size={13} color="#DC2626" />
                                <Text style={{ fontSize: 11, color: '#DC2626', fontWeight: '500' }}>{profileErrors.firstName}</Text>
                              </View>
                            )}
                          </View>
                          <View style={styles.wideFieldHalf}>
                            <Text style={[styles.wideFieldLabel, profileErrors.lastName && { color: '#DC2626' }]}>Last Name</Text>
                            <TextInput
                              style={[
                                styles.wideFieldInput,
                                profileErrors.lastName && { borderColor: '#DC2626', borderWidth: 1.5 }
                              ]}
                              value={profileLastName}
                              onChangeText={(val) => {
                                setProfileLastName(val);
                                if (profileErrors.lastName) setProfileErrors(prev => ({ ...prev, lastName: undefined }));
                              }}
                              placeholder="Last name"
                            />
                            {profileErrors.lastName && (
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                <Ionicons name="alert-circle-outline" size={13} color="#DC2626" />
                                <Text style={{ fontSize: 11, color: '#DC2626', fontWeight: '500' }}>{profileErrors.lastName}</Text>
                              </View>
                            )}
                          </View>
                        </View>
                        <View style={styles.wideFieldRow}>
                          <View style={styles.wideFieldHalf}>
                            <Text style={styles.wideFieldLabel}>Middle Name</Text>
                            <TextInput style={styles.wideFieldInput} value={profileMiddleName} onChangeText={setProfileMiddleName} placeholder="(Optional)" />
                          </View>
                          <View style={styles.wideFieldHalf}>
                            <Text style={styles.wideFieldLabel}>Phone</Text>
                            <TextInput style={styles.wideFieldInput} value={profilePhone} onChangeText={setProfilePhone} placeholder="(Optional)" />
                          </View>
                        </View>
                      </View>

                      {/* Contact & Work */}
                      <View style={styles.wideModalSection}>
                        <Text style={styles.wideSectionTitle}>Contact & Work</Text>
                        <View style={styles.wideFieldRow}>
                          <View style={styles.wideFieldFull}>
                            <Text style={[styles.wideFieldLabel, profileErrors.email && { color: '#DC2626' }]}>Email Address</Text>
                            <TextInput
                              style={[
                                styles.wideFieldInput,
                                profileErrors.email && { borderColor: '#DC2626', borderWidth: 1.5 }
                              ]}
                              value={profileEmail}
                              onChangeText={(val) => {
                                setProfileEmail(val);
                                if (profileErrors.email) setProfileErrors(prev => ({ ...prev, email: undefined }));
                              }}
                              autoCapitalize="none"
                              keyboardType="email-address"
                            />
                            {profileErrors.email && (
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                <Ionicons name="alert-circle-outline" size={13} color="#DC2626" />
                                <Text style={{ fontSize: 11, color: '#DC2626', fontWeight: '500' }}>{profileErrors.email}</Text>
                              </View>
                            )}
                          </View>
                        </View>
                        <View style={styles.wideFieldRow}>
                          <View style={styles.wideFieldFull}>
                            <Text style={[styles.wideFieldLabel, profileErrors.department && { color: '#DC2626' }]}>Department</Text>
                            <select
                              value={profileDepartment}
                              onChange={(e: any) => {
                                setProfileDepartment(e.target.value);
                                setProfileProgramHeadId('');
                                if (profileErrors.department) setProfileErrors(prev => ({ ...prev, department: undefined }));
                              }}
                              style={{
                                ...styles.wideFieldSelect,
                                ...(profileErrors.department ? { border: '1.5px solid #DC2626' } : {})
                              }}
                            >
                              {profileFilteredDepts.map((d: any) => <option key={d.id} value={d.display_name}>{d.display_name}</option>)}
                            </select>
                            {profileErrors.department && (
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                <Ionicons name="alert-circle-outline" size={13} color="#DC2626" />
                                <Text style={{ fontSize: 11, color: '#DC2626', fontWeight: '500' }}>{profileErrors.department}</Text>
                              </View>
                            )}
                          </View>
                        </View>
                        <View style={styles.wideFieldRow}>
                          <View style={styles.wideFieldFull}>
                            <Text style={styles.wideFieldLabel}>Program</Text>
                            <select
                              value={profileProgramHeadId}
                              onChange={(e: any) => setProfileProgramHeadId(e.target.value)}
                              style={styles.wideFieldSelect}
                            >
                              <option value="">
                                {profileDeptPrograms.length > 0 ? 'Select Program / Major' : 'No programs assigned to this department'}
                              </option>
                              {profileDeptPrograms.map((ph: any) => (
                                <option key={ph.id} value={String(ph.id)}>
                                  {ph.program_name || ph.name}
                                </option>
                              ))}
                            </select>
                          </View>
                        </View>
                      </View>
                    </View>

                    {/* ── RIGHT COLUMN ── */}
                    <View style={[styles.wideModalColumn, styles.wideModalColumnRight, width <= 600 && { borderLeftWidth: 0, paddingLeft: 0, paddingTop: 16 }]}>
                      {/* Account Settings */}
                      <View style={styles.wideModalSection}>
                        <Text style={styles.wideSectionTitle}>Account Settings</Text>
                        <View style={styles.wideFieldRow}>
                          <View style={styles.wideFieldFull}>
                            <Text style={styles.wideFieldLabel}>Role</Text>
                            <select
                              value={profileRole}
                              onChange={(e: any) => setProfileRole(e.target.value)}
                              style={styles.wideFieldSelect}
                            >
                              {ROLE_CATEGORIES.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                            </select>
                          </View>
                        </View>
                        <View style={styles.wideFieldRow}>
                          <View style={styles.wideFieldFull}>
                            <Text style={styles.wideFieldLabel}>Status</Text>
                            <View style={styles.wideStatusRow}>
                              <TouchableOpacity
                                style={[styles.wideStatusToggle, profileStatus === 'active' && styles.wideStatusActive]}
                                onPress={() => setProfileStatus('active')}
                              >
                                <View style={[styles.wideStatusDot, { backgroundColor: '#16A34A' }]} />
                                <Text style={[styles.wideStatusText, profileStatus === 'active' && { color: '#fff' }]}>Active</Text>
                              </TouchableOpacity>
                              <TouchableOpacity
                                style={[styles.wideStatusToggle, profileStatus === 'inactive' && styles.wideStatusInactive]}
                                onPress={() => setProfileStatus('inactive')}
                              >
                                <View style={[styles.wideStatusDot, { backgroundColor: '#DC2626' }]} />
                                <Text style={[styles.wideStatusText, profileStatus === 'inactive' && { color: '#fff' }]}>Inactive</Text>
                              </TouchableOpacity>
                            </View>
                          </View>
                        </View>
                      </View>

                      {/* Change Password */}
                      <View style={styles.wideModalSection}>
                        <Text style={styles.wideSectionTitle}>Change Password</Text>
                        <Text style={styles.wideFormHint}>Leave blank to keep current</Text>
                        <View style={styles.wideFieldRow}>
                          <View style={styles.wideFieldFull}>
                            <Text style={styles.wideFieldLabel}>New Password</Text>
                            <View style={styles.widePasswordWrapper}>
                              <TextInput
                                style={styles.widePasswordInput}
                                secureTextEntry={!showProfilePassword}
                                value={profilePassword}
                                onChangeText={setProfilePassword}
                                placeholder="Enter new password (optional)"
                                autoCapitalize="none"
                              />
                              <TouchableOpacity style={styles.widePasswordToggle} onPress={() => setShowProfilePassword(!showProfilePassword)}>
                                <Ionicons name={showProfilePassword ? 'eye-off-outline' : 'eye-outline'} size={18} color={Colors.textSecondary} />
                              </TouchableOpacity>
                            </View>
                          </View>
                        </View>
                        <View style={styles.wideFieldRow}>
                          <View style={styles.wideFieldFull}>
                            <Text style={styles.wideFieldLabel}>Confirm Password</Text>
                            <View style={styles.widePasswordWrapper}>
                              <TextInput
                                style={styles.widePasswordInput}
                                secureTextEntry={!showProfilePasswordConfirm}
                                value={profilePasswordConfirmation}
                                onChangeText={setProfilePasswordConfirmation}
                                placeholder="Re-enter password"
                                autoCapitalize="none"
                              />
                              <TouchableOpacity style={styles.widePasswordToggle} onPress={() => setShowProfilePasswordConfirm(!showProfilePasswordConfirm)}>
                                <Ionicons name={showProfilePasswordConfirm ? 'eye-off-outline' : 'eye-outline'} size={18} color={Colors.textSecondary} />
                              </TouchableOpacity>
                            </View>
                          </View>
                        </View>
                      </View>
                    </View>
                  </View>
                </ScrollView>

                {/* ── Footer Actions ── */}
                <View style={styles.wideModalFooter}>
                  <TouchableOpacity style={styles.wideCancelBtn} onPress={handleCloseProfile}>
                    <Text style={styles.wideCancelBtnText}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.wideSaveBtn, savingProfile && { opacity: 0.6 }]} onPress={handleSaveProfile} disabled={savingProfile}>
                    <Ionicons name="save-outline" size={16} color="#fff" />
                    <Text style={styles.wideSaveBtnText}>{savingProfile ? 'Saving...' : 'Save Changes'}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          </Modal>
        </View>
      )}

      {activeTab === 'tokens' && (
        (() => {
          const platformCards = [
            {
              id: 'facebook' as const,
              name: 'Facebook',
              description: 'Connect your Facebook Page for automatic publishing.',
              icon: 'logo-facebook' as const,
              color: '#1877F2',
              fields: [
                { key: 'facebook_page_id', label: 'Page ID', hint: 'Enter your Facebook Page ID', placeholder: '344674548722841' },
                { key: 'facebook_access_token', label: 'Access Token', hint: 'Enter your Facebook Page access token', placeholder: 'Enter your Facebook Page access token', sensitive: true },
              ],
            },
            {
              id: 'instagram' as const,
              name: 'Instagram',
              description: 'Connect your Instagram Business account for publishing.',
              icon: 'logo-instagram' as const,
              color: '#E1306C',
              fields: [
                { key: 'instagram_business_account_id', label: 'Business Account ID', hint: 'Enter your Instagram Business Account ID', placeholder: '17841405822304' },
                { key: 'instagram_access_token', label: 'Access Token', hint: 'Enter your Instagram access token', placeholder: 'Enter your Instagram access token', sensitive: true },
              ],
            },
            {
              id: 'wordpress' as const,
              name: 'Website',
              description: 'Connect your website for automatic publishing.',
              icon: 'globe-outline' as const,
              color: '#0073AA',
              fields: [
                { key: 'wordpress_url', label: 'Site URL', hint: 'Enter your WordPress site URL', placeholder: 'https://your-school.edu' },
                { key: 'wordpress_username', label: 'Username', hint: 'Enter your WordPress username', placeholder: 'Enter WordPress username' },
                { key: 'wordpress_app_password', label: 'Application Password', hint: 'Enter your WordPress Application Password', placeholder: 'Enter your WordPress Application Password', sensitive: true },
              ],
            },
          ];

          const isConnected = (platform: typeof platformCards[number]) =>
            verifiedConnections[platform.id] === true &&
            platform.fields.every((field) => {
              const savedValue = String(savedTokenFields[field.key] || '').trim();
              return Boolean(savedValue) && savedValue === String((tokenFields as any)[field.key] || '').trim();
            });

          return (
            <View style={styles.tokensPage}>
              <AISettingsPanel isVisible={activeTab === 'tokens'} />
              <View style={[styles.tokensHeader, !isLargeScreen && styles.tokensHeaderMobile]}>
                <View style={[{ flex: 1, minWidth: 0 }, !isLargeScreen && { width: '100%', flex: 0 }]}>
                  <Text style={[styles.tokensTitle, !isLargeScreen && styles.tokensTitleMobile]}>Platform Integrations</Text>
                  <Text style={styles.tokensSubtitle}>Manage your social media and website publishing connections.</Text>
                </View>
                {(tokenLastUpdated && tokenLastUpdated !== 'Never') ? (
                  <View style={styles.tokensUpdatedBadge}>
                    <Ionicons name="time-outline" size={14} color="#5B21B6" />
                    <Text style={styles.tokensUpdatedText}>
                      Last updated: {new Date(tokenLastUpdated).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    </Text>
                  </View>
                ) : null}
              </View>

              <View style={styles.tokensSecurityBanner}>
                <Ionicons name="shield-checkmark-outline" size={18} color="#6D28D9" />
                <Text style={styles.tokensSecurityText}>API credentials are encrypted and securely stored. Never share your access tokens.</Text>
              </View>

              <Card style={[styles.tokensMetaCard, !isLargeScreen && styles.tokensMetaCardMobile]}>
                <View style={[styles.tokensMetaContent, !isLargeScreen && styles.tokensMetaContentMobile]}>
                  <View style={styles.tokensMetaIcon}>
                    <Ionicons name="shield-outline" size={18} color="#6D28D9" />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.tokensMetaTitle}>Meta publishing requirements</Text>
                    <Text style={styles.tokensMetaText}>
                      Use a Facebook Page Access Token with pages_manage_posts, pages_read_engagement, pages_show_list, instagram_basic, and instagram_content_publish. The same Page token can be used for Facebook and Instagram publishing.
                    </Text>
                  </View>
                </View>
                <View style={[styles.tokensMetaActions, !isLargeScreen && styles.tokensMetaActionsMobile]}>
                  <TouchableOpacity
                    onPress={handleUseFacebookTokenForInstagram}
                    disabled={!tokenFields.facebook_access_token || savingTokens}
                    style={[styles.tokensSecondaryButton, !isLargeScreen && styles.tokensFullWidthButton, (!tokenFields.facebook_access_token || savingTokens) && styles.tokensButtonDisabled]}
                  >
                    <Ionicons name="copy-outline" size={15} color="#5B21B6" />
                    <Text style={[styles.tokensSecondaryButtonText, !isLargeScreen && { textAlign: 'center' }]}>Use Facebook Token for Instagram</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={handleSaveAndValidatePublishingSetup}
                    disabled={savingTokens || validatingTokens}
                    style={[styles.tokensPrimaryButton, !isLargeScreen && styles.tokensFullWidthButton, (savingTokens || validatingTokens) && styles.tokensButtonDisabled]}
                  >
                    <Ionicons name="checkmark-circle-outline" size={16} color="#FFFFFF" />
                    <Text style={[styles.tokensPrimaryButtonText, !isLargeScreen && { textAlign: 'center' }]}>
                      {validatingTokens ? 'Validating Meta Setup...' : 'Save & Validate Publishing Setup'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </Card>

              {platformCards.map((platform) => {
                const isSavingThisPlatform =
                  savingTokenPlatform === platform.id ||
                  (savingTokenPlatform === 'meta' && (platform.id === 'facebook' || platform.id === 'instagram'));

                // Has any non-empty value in input fields
                const hasValues = platform.fields.some((field) =>
                  Boolean(String((tokenFields as any)[field.key] || '').trim())
                );

                // Has any saved value in database
                const hasSavedValues = platform.fields.some((field) =>
                  Boolean(String(savedTokenFields[field.key] || '').trim())
                );

                // Already saved and completely unchanged
                const isSavedAndUnchanged =
                  hasValues &&
                  platform.fields.every((field) => {
                    const currentVal = String((tokenFields as any)[field.key] || '').trim();
                    const savedVal = String(savedTokenFields[field.key] || '').trim();
                    return Boolean(currentVal) && currentVal === savedVal;
                  });

                // Disable Save Changes if:
                // 1) Currently saving
                // 2) No values entered
                // 3) Already saved and no changes made (no longer clickable until edited or cleared)
                const isSaveDisabled = savingTokens || !hasValues || isSavedAndUnchanged;

                // Clear is disabled if currently saving or if fields and saved values are both empty
                const isClearDisabled = savingTokens || (!hasValues && !hasSavedValues);

                return (
                  <Card key={platform.id} style={[styles.tokensIntegrationCard, !isLargeScreen && styles.tokensIntegrationCardMobile]}>
                    <View style={[styles.tokensPlatformIntro, !isLargeScreen && styles.tokensPlatformIntroMobile]}>
                      <View style={[styles.tokensPlatformIcon, { backgroundColor: platform.color }]}>
                        <Ionicons name={platform.icon as any} size={25} color="#FFFFFF" />
                      </View>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={styles.tokensPlatformName}>{platform.name}</Text>
                        <Text style={styles.tokensPlatformDescription}>{platform.description}</Text>
                        <View style={[styles.tokensConnectionBadge, isConnected(platform) && styles.tokensConnectionBadgeConnected]}>
                          <View style={[styles.tokensConnectionDot, isConnected(platform) && styles.tokensConnectionDotConnected]} />
                          <Text style={[styles.tokensConnectionText, isConnected(platform) && styles.tokensConnectionTextConnected]}>
                            {isConnected(platform) ? 'Connected' : 'Not Connected'}
                          </Text>
                        </View>
                      </View>
                    </View>

                    <View style={styles.tokensFormPanel}>
                      <View style={[styles.tokensFieldGrid, !isLargeScreen && styles.tokensFieldGridMobile]}>
                        {platform.fields.map((field) => (
                          <View key={field.key} style={styles.tokensField}>
                            <View style={styles.tokensLabelRow}>
                              <Text style={styles.tokensFieldLabel}>{field.label}</Text>
                              <Ionicons name="help-circle-outline" size={13} color="#94A3B8" />
                            </View>
                            <View style={styles.tokensInputWrap}>
                              <TextInput
                                style={styles.tokensInput as any}
                                placeholder={field.placeholder}
                                placeholderTextColor="#94A3B8"
                                value={(tokenFields as any)[field.key]}
                                secureTextEntry={field.sensitive && !showTokenField[field.key]}
                                onChangeText={(v) => setTokenFields(prev => ({ ...prev, [field.key]: v }))}
                              />
                              {field.sensitive ? (
                                <TouchableOpacity onPress={() => toggleTokenVisibility(field.key)} style={styles.tokensEyeButton}>
                                  <Ionicons name={showTokenField[field.key] ? 'eye-off-outline' : 'eye-outline'} size={18} color="#64748B" />
                                </TouchableOpacity>
                              ) : null}
                            </View>
                            <Text style={styles.tokensFieldHint}>{field.hint}</Text>
                          </View>
                        ))}
                      </View>
                      <View style={[styles.tokensCardActions, !isLargeScreen && styles.tokensCardActionsMobile]}>
                        <TouchableOpacity
                          onPress={() => handleClearPlatformTokens(platform.id)}
                          disabled={isClearDisabled}
                          style={[styles.tokensClearButton, !isLargeScreen && styles.tokensFullWidthButton, isClearDisabled && styles.tokensButtonDisabled]}
                        >
                          <Text style={styles.tokensClearButtonText}>Clear</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          onPress={() => handleSavePlatformTokens(platform.id)}
                          disabled={isSaveDisabled}
                          style={[
                            styles.tokensSaveButton,
                            !isLargeScreen && styles.tokensFullWidthButton,
                            isSaveDisabled && {
                              backgroundColor: isSavedAndUnchanged ? '#64748B' : '#94A3B8',
                              opacity: 0.7,
                              cursor: 'not-allowed' as any,
                            },
                          ]}
                        >
                          <Ionicons
                            name={isSavingThisPlatform ? 'sync-outline' : isSavedAndUnchanged ? 'checkmark-circle-outline' : 'save-outline'}
                            size={15}
                            color="#FFFFFF"
                          />
                          <Text style={styles.tokensSaveButtonText}>
                            {isSavingThisPlatform ? 'Saving...' : isSavedAndUnchanged ? 'Saved' : 'Save Changes'}
                          </Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  </Card>
                );
              })}
            </View>
          );
        })()
      )}

      {/* ── EMAIL SETTINGS TAB ── */}
      {activeTab === 'developer-api' && (
        <View style={{ gap: 20 }}>
          <Card style={styles.userCard}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
              <View>
                <Text style={{ fontSize: 18, fontWeight: '700', color: Colors.textPrimary }}>Developer API Tokens</Text>
                <Text style={{ fontSize: 14, color: Colors.textSecondary, marginTop: 4 }}>Manage tokens for external system integrations.</Text>
              </View>
            </View>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 20 }}>
              <TextInput
                style={[styles.searchInput, { flex: 1, minWidth: 180, backgroundColor: '#F9FAFB' }]}
                placeholder="Token Name (e.g. Main Website)"
                value={newTokenName}
                onChangeText={setNewTokenName}
              />
              <TouchableOpacity
                style={{ backgroundColor: '#0B2545', height: 38, paddingHorizontal: 16, borderRadius: 8, justifyContent: 'center' }}
                onPress={generateApiToken}
              >
                <Text style={{ color: '#fff', fontWeight: '600' }}>Generate Token</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={{ backgroundColor: Colors.background, height: 38, paddingHorizontal: 16, borderRadius: 8, justifyContent: 'center', borderWidth: 1, borderColor: Colors.border, flexDirection: 'row', alignItems: 'center', gap: 6 }}
                onPress={() => setShowApiDocs(true)}
              >
                <Ionicons name="document-text-outline" size={18} color="#4B5563" />
                <Text style={{ color: '#4B5563', fontWeight: '600' }}>API Docs</Text>
              </TouchableOpacity>
            </View>

            <Modal visible={!!generatedToken} transparent animationType="fade">
              <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center', padding: 20 }}>
                <View style={{ backgroundColor: '#fff', width: '100%', maxWidth: 450, borderRadius: 16, overflow: 'hidden', shadowColor: '#000', shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.1, shadowRadius: 20, elevation: 10 }}>
                  <View style={{ backgroundColor: '#0B2545', padding: 24, alignItems: 'center' }}>
                    <Ionicons name="key-outline" size={48} color="#FFC72C" />
                    <Text style={{ color: '#fff', fontSize: 20, fontWeight: '700', marginTop: 12, fontFamily: 'Kameron_700Bold' }}>Token Generated Successfully!</Text>
                  </View>
                  <View style={{ padding: 24 }}>
                    <Text style={{ color: '#4B5563', fontSize: 14, textAlign: 'center', marginBottom: 20, lineHeight: 22 }}>
                      Please copy your new developer token now. For your security, <Text style={{ fontWeight: '700', color: '#EF4444' }}>it will never be shown again</Text>.
                    </Text>
                    
                    <View style={{ backgroundColor: Colors.background, padding: 16, borderRadius: 8, borderWidth: 1, borderColor: Colors.border, marginBottom: 24 }}>
                      <Text selectable style={{ fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace', color: Colors.textPrimary, fontSize: 16, textAlign: 'center', fontWeight: '500' }}>
                        {generatedToken?.plain_text_token}
                      </Text>
                    </View>

                    <TouchableOpacity
                      style={{ backgroundColor: '#0B2545', paddingVertical: 14, borderRadius: 8, alignItems: 'center' }}
                      onPress={() => setGeneratedToken(null)}
                    >
                      <Text style={{ color: '#fff', fontWeight: '700', fontSize: 15 }}>I've copied it</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            </Modal>

            {/* Revoke Confirmation Modal */}
            <Modal visible={!!revokeConfirmId} transparent animationType="fade">
              <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center', padding: 20 }}>
                <View style={{ backgroundColor: '#fff', width: '100%', maxWidth: 450, borderRadius: 16, overflow: 'hidden', shadowColor: '#000', shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.1, shadowRadius: 20, elevation: 10 }}>
                  <View style={{ backgroundColor: '#DC2626', padding: 24, alignItems: 'center' }}>
                    <Ionicons name="warning-outline" size={48} color="#FEF2F2" />
                    <Text style={{ color: '#fff', fontSize: 20, fontWeight: '700', marginTop: 12, fontFamily: 'Kameron_700Bold' }}>Revoke API Token</Text>
                  </View>
                  <View style={{ padding: 24 }}>
                    <Text style={{ color: '#4B5563', fontSize: 14, textAlign: 'center', marginBottom: 20, lineHeight: 22 }}>
                      Are you sure you want to revoke this API token? Any applications using it will <Text style={{ fontWeight: '700', color: '#DC2626' }}>lose access immediately</Text>. This action cannot be undone.
                    </Text>
                    
                    <View style={{ flexDirection: 'row', gap: 12 }}>
                      <TouchableOpacity
                        style={{ flex: 1, backgroundColor: Colors.background, paddingVertical: 14, borderRadius: 8, alignItems: 'center', borderWidth: 1, borderColor: Colors.border }}
                        onPress={() => setRevokeConfirmId(null)}
                      >
                        <Text style={{ color: '#4B5563', fontWeight: '600', fontSize: 15 }}>Cancel</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={{ flex: 1, backgroundColor: '#DC2626', paddingVertical: 14, borderRadius: 8, alignItems: 'center' }}
                        onPress={executeRevokeToken}
                      >
                        <Text style={{ color: '#fff', fontWeight: '700', fontSize: 15 }}>Yes, Revoke</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                </View>
              </View>
            </Modal>

            {/* API Documentation Modal */}
            <Modal visible={showApiDocs} transparent animationType="fade">
              <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center', padding: 20 }}>
                <View style={{ backgroundColor: '#fff', width: '100%', maxWidth: 760, maxHeight: '92%', borderRadius: 16, overflow: 'hidden', shadowColor: '#000', shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.15, shadowRadius: 20, elevation: 10 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#0B2545', paddingHorizontal: 24, paddingVertical: 18 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                      <Ionicons name="document-text" size={24} color="#fff" />
                      <Text style={{ color: '#fff', fontSize: 18, fontWeight: '700', fontFamily: 'Kameron_700Bold' }}>API & AI Agent Integration Guide</Text>
                    </View>
                    <TouchableOpacity onPress={() => setShowApiDocs(false)} style={{ padding: 4 }}>
                      <Ionicons name="close" size={24} color="#CBD5E1" />
                    </TouchableOpacity>
                  </View>
                  
                  <ScrollView style={{ padding: 24 }}>
                    <Text style={{ fontSize: 14, color: Colors.textPrimary, marginBottom: 16, lineHeight: 22 }}>
                      PostFlow supports both external CMS integrations and <Text style={{ fontWeight: '700', color: '#0B2545' }}>AI Agents</Text> (ChatGPT, Antigravity, Codex, Hermes, Telegram bots). Include your Developer API Token as a Bearer token in the <Text style={{ fontWeight: '700' }}>Authorization</Text> header.
                    </Text>

                    {/* Agent OpenAPI Schema Card */}
                    <View style={{ backgroundColor: '#EEF2FF', padding: 16, borderRadius: 10, borderWidth: 1, borderColor: '#C7D2FE', marginBottom: 20 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                        <Ionicons name="sparkles" size={18} color="#4338CA" />
                        <Text style={{ fontWeight: '700', color: '#3730A3', fontSize: 14 }}>OpenAPI 3.0 Machine Schema (For ChatGPT, Antigravity & Codex)</Text>
                      </View>
                      <Text style={{ color: '#4338CA', fontSize: 13, lineHeight: 20, marginBottom: 10 }}>
                        Import this schema directly into Custom GPT Actions, Antigravity skills, or API tools to let the AI automatically understand all CRUD commands and direct publishing.
                      </Text>
                      <View style={{ backgroundColor: '#fff', padding: 10, borderRadius: 6, borderWidth: 1, borderColor: '#C7D2FE' }}>
                        <Text selectable style={{ fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace', color: '#1E1B4B', fontSize: 13, fontWeight: '600' }}>
                          GET {typeof window !== 'undefined' ? window.location.origin : 'https://postflow.jmc.edu.ph'}/api/agent/openapi.json
                        </Text>
                      </View>
                    </View>

                    {/* Endpoints Table Summary */}
                    <Text style={{ fontSize: 13, fontWeight: '700', color: Colors.textPrimary, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8 }}>Available Agent Endpoints</Text>
                    <View style={{ backgroundColor: '#F8FAFC', borderRadius: 8, borderWidth: 1, borderColor: '#E2E8F0', padding: 12, marginBottom: 20 }}>
                      <Text style={{ fontSize: 12, fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace', color: '#0F172A', lineHeight: 22 }}>
                        • <Text style={{ fontWeight: '700', color: '#2563EB' }}>POST</Text> /api/agent/posts  (Create post or Direct Publish)<Text style={{ color: '#059669', fontWeight: '700' }}> [bypass_approval: true]</Text>{'\n'}
                        • <Text style={{ fontWeight: '700', color: '#059669' }}>GET</Text>  /api/agent/posts  (List & search posts with filters){'\n'}
                        • <Text style={{ fontWeight: '700', color: '#059669' }}>GET</Text>  /api/agent/posts/{'{id}'}  (Get full details & live URLs){'\n'}
                        • <Text style={{ fontWeight: '700', color: '#D97706' }}>PUT</Text>  /api/agent/posts/{'{id}'}  (Update title, narrative, platforms){'\n'}
                        • <Text style={{ fontWeight: '700', color: '#DC2626' }}>DEL</Text>  /api/agent/posts/{'{id}'}  (Delete post){'\n'}
                        • <Text style={{ fontWeight: '700', color: '#2563EB' }}>POST</Text> /api/agent/posts/{'{id}'}/publish  (Force direct publish){'\n'}
                        • <Text style={{ fontWeight: '700', color: '#059669' }}>GET</Text>  /api/agent/security-alerts  (Intruder logs & server errors){'\n'}
                        • <Text style={{ fontWeight: '700', color: '#059669' }}>GET</Text>  /api/agent/system-health  (Health & platform status)
                      </Text>
                    </View>

                    {/* Example 1: Direct Publish / Bypass Approval */}
                    <Text style={{ fontSize: 13, fontWeight: '700', color: Colors.textPrimary, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8 }}>
                      Example 1: Create & Direct Publish (Bypass Approval Workflow)
                    </Text>
                    <View style={{ backgroundColor: '#1E293B', padding: 16, borderRadius: 8, marginBottom: 20 }}>
                      <Text selectable style={{ fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace', color: '#E2E8F0', fontSize: 12, lineHeight: 18 }}>
                        {`fetch('${typeof window !== 'undefined' ? window.location.origin : 'https://postflow.jmc.edu.ph'}/api/agent/posts', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'Authorization': 'Bearer YOUR_DEVELOPER_TOKEN'
  },
  body: JSON.stringify({
    title: "Campus Library Extended Hours",
    caption_narrative: "Library will remain open until 10:00 PM tonight for exam week.",
    target_platforms: ["facebook", "instagram"],
    image_url: "https://example.com/banner.jpg",
    bypass_approval: true // <--- Set to true to bypass approval workflow and publish immediately!
  })
})`}
                      </Text>
                    </View>

                    {/* Example 2: Security & Hacker Monitor */}
                    <Text style={{ fontSize: 13, fontWeight: '700', color: Colors.textPrimary, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8 }}>
                      Example 2: Inspect Security Alerts & Hacker Activity (Vacation Monitor)
                    </Text>
                    <View style={{ backgroundColor: '#1E293B', padding: 16, borderRadius: 8, marginBottom: 20 }}>
                      <Text selectable style={{ fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace', color: '#E2E8F0', fontSize: 12, lineHeight: 18 }}>
                        {`// Query recent brute force lockouts, unauthorized tampering, or server exceptions
fetch('${typeof window !== 'undefined' ? window.location.origin : 'https://postflow.jmc.edu.ph'}/api/agent/security-alerts?limit=10', {
  headers: {
    'Accept': 'application/json',
    'Authorization': 'Bearer YOUR_DEVELOPER_TOKEN'
  }
})`}
                      </Text>
                    </View>

                    {/* Security Note */}
                    <View style={{ backgroundColor: '#FEF2F2', padding: 16, borderRadius: 8, borderWidth: 1, borderColor: '#FECACA', marginBottom: 20 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                        <Ionicons name="shield-checkmark" size={16} color="#DC2626" />
                        <Text style={{ fontWeight: '700', color: '#991B1B', fontSize: 13 }}>Security Controls</Text>
                      </View>
                      <Text style={{ color: '#7F1D1D', fontSize: 13, lineHeight: 20 }}>
                        • All requests require Bearer token authentication. Unauthorized requests return 401.{'\n'}
                        • Direct publishing (`bypass_approval`) and post deletion require IT Admin privileges.{'\n'}
                        • If a token is compromised, click "Revoke" below to invalidate it instantly.
                      </Text>
                    </View>
                  </ScrollView>
                </View>
              </View>
            </Modal>

            <View style={{ backgroundColor: '#F9FAFB', borderRadius: 8, overflow: 'hidden', borderWidth: 1, borderColor: Colors.border }}>
              <View style={{ flexDirection: 'row', padding: 12, backgroundColor: Colors.background, borderBottomWidth: 1, borderBottomColor: Colors.border }}>
                <Text style={{ flex: 2, fontWeight: '600', color: Colors.textPrimary, fontSize: 12 }}>NAME</Text>
                <Text style={{ flex: 1, fontWeight: '600', color: Colors.textPrimary, fontSize: 12 }}>CREATED</Text>
                <Text style={{ flex: 1, fontWeight: '600', color: Colors.textPrimary, fontSize: 12 }}>LAST USED</Text>
                <Text style={{ width: 80, fontWeight: '600', color: Colors.textPrimary, fontSize: 12, textAlign: 'right' }}>ACTION</Text>
              </View>
              
              {apiTokens.length === 0 ? (
                <View style={{ padding: 24, alignItems: 'center' }}>
                  <Ionicons name="key-outline" size={32} color="#9CA3AF" style={{ marginBottom: 8 }} />
                  <Text style={{ color: Colors.textSecondary }}>No API tokens generated yet.</Text>
                </View>
              ) : (
                apiTokens.map((token: any) => (
                  <View key={token.id} style={{ flexDirection: 'row', padding: 16, borderBottomWidth: 1, borderBottomColor: Colors.background, alignItems: 'center' }}>
                    <Text style={{ flex: 2, color: Colors.textPrimary, fontWeight: '500' }}>{token.name}</Text>
                    <Text style={{ flex: 1, color: Colors.textSecondary, fontSize: 13 }}>{new Date(token.created_at).toLocaleDateString()}</Text>
                    <Text style={{ flex: 1, color: Colors.textSecondary, fontSize: 13 }}>{token.last_used_at ? new Date(token.last_used_at).toLocaleDateString() : 'Never'}</Text>
                    <TouchableOpacity
                      style={{ width: 80, alignItems: 'flex-end' }}
                      onPress={() => requestRevokeToken(token.id)}
                    >
                      <Text style={{ color: '#EF4444', fontWeight: '600', fontSize: 13 }}>Revoke</Text>
                    </TouchableOpacity>
                  </View>
                ))
              )}
            </View>
          </Card>
        </View>
      )}

      {activeTab === 'email-settings' && (
        <View style={styles.emailPage}>
          <Card style={[styles.emailHeroCard, { flexWrap: 'wrap' }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 18, flex: 1, minWidth: 280 }}>
              <View style={styles.emailHeroIcon}>
                <Ionicons name="mail" size={24} color="#4F46E5" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.emailHeroTitle}>Email Notification Settings</Text>
                <Text style={styles.emailHeroSubtitle}>Configure the SMTP server used to send approval, publishing, and alert emails to users and admins.</Text>
              </View>
            </View>

            <TouchableOpacity
              onPress={() => setIsTemplateModalOpen(true)}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                backgroundColor: emailFields.email_template_brand_color || '#800000',
                paddingHorizontal: 18,
                paddingVertical: 12,
                borderRadius: 8,
                flexShrink: 0,
                shadowColor: '#800000',
                shadowOffset: { width: 0, height: 2 },
                shadowOpacity: 0.25,
                shadowRadius: 4,
                elevation: 3,
              }}
            >
              <Text style={{ color: '#FFFFFF', fontWeight: '800', fontSize: 13 }}>Customize Email Template</Text>
            </TouchableOpacity>
          </Card>

          <View style={[styles.emailLayout, !isLargeScreen && styles.emailLayoutStacked]}>
            <Card style={[styles.emailSmtpCard, !isLargeScreen && styles.emailSmtpCardMobile]}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 6 }}>
                <Text style={styles.emailCardTitle}>Email Provider Configuration</Text>
                <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                  <TouchableOpacity
                    onPress={() => {
                      setEmailFields(p => ({
                        ...p,
                        mail_host: 'smtp.resend.com',
                        mail_port: '465',
                        mail_encryption: 'ssl',
                        mail_username: 'resend',
                      }));
                    }}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 5,
                      backgroundColor: (emailFields.mail_host || '').toLowerCase().includes('resend') ? '#4F46E5' : '#F1F5F9',
                      paddingHorizontal: 10,
                      paddingVertical: 5,
                      borderRadius: 6,
                    }}
                  >
                    <Ionicons name="flash" size={13} color={(emailFields.mail_host || '').toLowerCase().includes('resend') ? '#FFFFFF' : '#475569'} />
                    <Text style={{ fontSize: 11, fontWeight: '700', color: (emailFields.mail_host || '').toLowerCase().includes('resend') ? '#FFFFFF' : '#475569' }}>
                      Resend (Cloud API)
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={() => {
                      setEmailFields(p => ({
                        ...p,
                        mail_host: 'smtp.gmail.com',
                        mail_port: '587',
                        mail_encryption: 'tls',
                      }));
                    }}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 5,
                      backgroundColor: (emailFields.mail_host || '').toLowerCase().includes('gmail') ? '#4F46E5' : '#F1F5F9',
                      paddingHorizontal: 10,
                      paddingVertical: 5,
                      borderRadius: 6,
                    }}
                  >
                    <Ionicons name="logo-google" size={13} color={(emailFields.mail_host || '').toLowerCase().includes('gmail') ? '#FFFFFF' : '#475569'} />
                    <Text style={{ fontSize: 11, fontWeight: '700', color: (emailFields.mail_host || '').toLowerCase().includes('gmail') ? '#FFFFFF' : '#475569' }}>
                      Gmail
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={() => {
                      setEmailFields(p => ({
                        ...p,
                        mail_host: 'smtp.sendgrid.net',
                        mail_port: '587',
                        mail_encryption: 'tls',
                        mail_username: 'apikey',
                      }));
                    }}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 5,
                      backgroundColor: (emailFields.mail_host || '').toLowerCase().includes('sendgrid') ? '#4F46E5' : '#F1F5F9',
                      paddingHorizontal: 10,
                      paddingVertical: 5,
                      borderRadius: 6,
                    }}
                  >
                    <Ionicons name="send-outline" size={13} color={(emailFields.mail_host || '').toLowerCase().includes('sendgrid') ? '#FFFFFF' : '#475569'} />
                    <Text style={{ fontSize: 11, fontWeight: '700', color: (emailFields.mail_host || '').toLowerCase().includes('sendgrid') ? '#FFFFFF' : '#475569' }}>
                      SendGrid
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>

              <Text style={styles.emailCardSubtitle}>
                {(emailFields.mail_host || '').toLowerCase().includes('resend') || (emailFields.mail_password || '').startsWith('re_') ? (
                  <Text style={{ color: '#4F46E5', fontWeight: '600' }}>
                    ⚡ Resend HTTPS API Active: Outbound emails are sent securely via Resend HTTP API (bypasses Railway SMTP port blocks). Enter your Resend API Key (starts with re_) as the Password.
                  </Text>
                ) : (emailFields.mail_host || '').toLowerCase().includes('sendgrid') || (emailFields.mail_password || '').startsWith('SG.') ? (
                  <Text style={{ color: '#059669', fontWeight: '600' }}>
                    ⚡ SendGrid HTTPS API Active: Outbound emails are sent securely via SendGrid API. Enter your SendGrid API Key (starts with SG.) as the Password.
                  </Text>
                ) : (
                  <Text>
                    Use Resend, SendGrid, or your Gmail account. For Gmail, generate an App Password from{' '}
                    <Text style={styles.emailLinkText}>Google Account - Security - App Passwords</Text>.
                  </Text>
                )}
              </Text>

              <View style={[styles.emailTwoColumnRow, !isLargeScreen && styles.emailColumnRow]}>
                <View style={[styles.emailField, { flex: 2 }]}>
                  <Text style={styles.emailFieldLabel}>SMTP Host / API</Text>
                  <View style={styles.emailInputWrap}>
                    <Ionicons name="server-outline" size={19} color="#94A3B8" />
                    <TextInput
                      style={styles.emailInput as any}
                      value={emailFields.mail_host}
                      onChangeText={v => setEmailFields(p => ({ ...p, mail_host: v }))}
                      placeholder="smtp.resend.com"
                      placeholderTextColor="#94A3B8"
                    />
                  </View>
                </View>
                <View style={[styles.emailField, { flex: 1 }]}>
                  <Text style={styles.emailFieldLabel}>Port</Text>
                  <View style={styles.emailInputWrap}>
                    <Ionicons name="hardware-chip-outline" size={18} color="#94A3B8" />
                    <TextInput
                      style={styles.emailInput as any}
                      value={emailFields.mail_port}
                      onChangeText={v => setEmailFields(p => ({ ...p, mail_port: v }))}
                      placeholder="465"
                      placeholderTextColor="#94A3B8"
                      keyboardType="numeric"
                    />
                  </View>
                </View>
              </View>

              <View style={styles.emailField}>
                <Text style={styles.emailFieldLabel}>Encryption</Text>
                <View style={styles.emailEncryptionRow}>
                  {['tls', 'ssl', ''].map(enc => {
                    const selected = emailFields.mail_encryption === enc;
                    return (
                      <TouchableOpacity
                        key={enc || 'none'}
                        onPress={() => setEmailFields(p => ({ ...p, mail_encryption: enc }))}
                        style={[styles.emailEncryptionOption, selected && styles.emailEncryptionOptionActive]}
                      >
                        <View style={[styles.emailRadio, selected && styles.emailRadioActive]}>
                          {selected ? <View style={styles.emailRadioInner} /> : null}
                        </View>
                        <Text style={[styles.emailEncryptionText, selected && styles.emailEncryptionTextActive]}>
                          {enc === '' ? 'None' : enc.toUpperCase()}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              <View style={styles.emailInfoBanner}>
                <Ionicons name="information-circle-outline" size={17} color="#4F46E5" />
                <Text style={styles.emailInfoText}>TLS is recommended for better security.</Text>
              </View>

              <View style={[styles.emailTwoColumnRow, !isLargeScreen && styles.emailColumnRow]}>
                <View style={styles.emailField}>
                  <Text style={styles.emailFieldLabel}>
                    {(emailFields.mail_host || '').toLowerCase().includes('resend')
                      ? 'Username (e.g. resend)'
                      : (emailFields.mail_host || '').toLowerCase().includes('sendgrid')
                      ? 'Username (apikey)'
                      : 'Gmail Username (Email Address)'}
                  </Text>
                  <View style={styles.emailInputWrap}>
                    <Ionicons name="mail-outline" size={18} color="#94A3B8" />
                    <TextInput
                      style={styles.emailInput as any}
                      value={emailFields.mail_username}
                      onChangeText={v => setEmailFields(p => ({ ...p, mail_username: v }))}
                      placeholder={
                        (emailFields.mail_host || '').toLowerCase().includes('resend')
                          ? 'resend'
                          : (emailFields.mail_host || '').toLowerCase().includes('sendgrid')
                          ? 'apikey'
                          : 'your-school-email@gmail.com'
                      }
                      placeholderTextColor="#94A3B8"
                      keyboardType="email-address"
                      autoCapitalize="none"
                    />
                  </View>
                </View>
                <View style={styles.emailField}>
                  <Text style={styles.emailFieldLabel}>
                    {(emailFields.mail_host || '').toLowerCase().includes('resend')
                      ? 'Resend API Key'
                      : (emailFields.mail_host || '').toLowerCase().includes('sendgrid')
                      ? 'SendGrid API Key'
                      : 'Gmail App Password'}{' '}
                    {emailPasswordSet && <Text style={styles.emailPasswordSetText}>Password is set</Text>}
                  </Text>
                  <View style={styles.emailInputWrap}>
                    <Ionicons name="apps-outline" size={18} color="#94A3B8" />
                    <TextInput
                      style={styles.emailInput as any}
                      value={emailFields.mail_password}
                      onChangeText={v => setEmailFields(p => ({ ...p, mail_password: v }))}
                      placeholder={
                        emailPasswordSet
                          ? 'Leave blank to keep current'
                          : (emailFields.mail_host || '').toLowerCase().includes('resend')
                          ? 're_123456789...'
                          : (emailFields.mail_host || '').toLowerCase().includes('sendgrid')
                          ? 'SG.123456789...'
                          : 'Enter Gmail App Password'
                      }
                      placeholderTextColor="#94A3B8"
                      secureTextEntry={!showEmailPassword}
                      autoCapitalize="none"
                    />
                    <TouchableOpacity onPress={() => setShowEmailPassword(p => !p)} style={styles.emailEyeButton}>
                      <Ionicons name={showEmailPassword ? 'eye-off-outline' : 'eye-outline'} size={18} color="#64748B" />
                    </TouchableOpacity>
                  </View>
                </View>
              </View>

              <View style={styles.emailWarningBanner}>
                <Ionicons name="shield-checkmark-outline" size={17} color="#4F46E5" />
                <Text style={styles.emailInfoText}>
                  {(emailFields.mail_host || '').toLowerCase().includes('resend')
                    ? 'Resend API keys start with re_ — obtain your key from resend.com/api-keys.'
                    : (emailFields.mail_host || '').toLowerCase().includes('sendgrid')
                    ? 'SendGrid API keys start with SG. — obtain your key from app.sendgrid.com.'
                    : 'Not your regular Gmail password - generate an App Password from Google Account - Security.'}
                </Text>
              </View>
            </Card>

            <View style={[styles.emailSideColumn, !isLargeScreen && styles.emailSideColumnMobile]}>
              <Card style={styles.emailSenderCard}>
                <Text style={styles.emailCardTitle}>Sender Identity</Text>
                <Text style={styles.emailCardSubtitle}>The name and email address that recipients will see in their inbox.</Text>

                <View style={styles.emailField}>
                  <Text style={styles.emailFieldLabel}>From Name</Text>
                  <View style={styles.emailInputWrap}>
                    <Ionicons name="person-outline" size={18} color="#94A3B8" />
                    <TextInput
                      style={styles.emailInput as any}
                      value={emailFields.mail_from_name}
                      onChangeText={v => setEmailFields(p => ({ ...p, mail_from_name: v }))}
                      placeholder="JMCFI PostFlow"
                      placeholderTextColor="#94A3B8"
                    />
                  </View>
                </View>

                <View style={styles.emailField}>
                  <Text style={styles.emailFieldLabel}>From Email Address</Text>
                  <View style={styles.emailInputWrap}>
                    <Ionicons name="mail-outline" size={18} color="#94A3B8" />
                    <TextInput
                      style={styles.emailInput as any}
                      value={emailFields.mail_from_address}
                      onChangeText={v => setEmailFields(p => ({ ...p, mail_from_address: v }))}
                      placeholder="postflow@jmc.edu.ph"
                      placeholderTextColor="#94A3B8"
                      keyboardType="email-address"
                      autoCapitalize="none"
                    />
                  </View>
                </View>
              </Card>

              <TouchableOpacity
                onPress={handleTestEmail}
                disabled={testingEmail}
                style={[styles.emailTestButton, testingEmail && styles.emailButtonDisabled]}
              >
                <Ionicons name="paper-plane-outline" size={22} color="#4F46E5" />
                <View>
                  <Text style={styles.emailTestButtonText}>{testingEmail ? 'Sending...' : 'Send Test Email'}</Text>
                  <Text style={styles.emailTestButtonSubtext}>Send a test email to verify your settings</Text>
                </View>
              </TouchableOpacity>

              <TouchableOpacity
                onPress={handleSaveEmailSettings}
                disabled={savingEmail}
                style={[styles.emailSaveButton, savingEmail && styles.emailButtonDisabled]}
              >
                <Ionicons name="save-outline" size={20} color="#FFFFFF" />
                <View>
                  <Text style={styles.emailSaveButtonText}>{savingEmail ? 'Saving...' : 'Save Settings'}</Text>
                  <Text style={styles.emailSaveButtonSubtext}>Save and apply email configuration</Text>
                </View>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      )}

      {/* Live Email Template Builder Modal */}
      <Modal
        visible={isTemplateModalOpen}
        animationType="fade"
        transparent={true}
        onRequestClose={() => setIsTemplateModalOpen(false)}
      >
        <View style={{
          flex: 1,
          backgroundColor: 'rgba(15, 23, 42, 0.72)',
          justifyContent: 'center',
          alignItems: 'center',
          padding: 16,
        }}>
          <View style={{
            width: '100%',
            maxWidth: 1180,
            maxHeight: '92%',
            backgroundColor: '#FFFFFF',
            borderRadius: 16,
            shadowColor: '#000',
            shadowOffset: { width: 0, height: 12 },
            shadowOpacity: 0.25,
            shadowRadius: 24,
            elevation: 12,
            overflow: 'hidden',
            flexDirection: 'column',
          }}>
            {/* Modal Header */}
            <View style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center',
              paddingHorizontal: 24,
              paddingVertical: 16,
              borderBottomWidth: 1,
              borderBottomColor: '#E2E8F0',
              backgroundColor: '#F8FAFC',
            }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
                <View style={{
                  width: 40,
                  height: 40,
                  borderRadius: 10,
                  backgroundColor: emailFields.email_template_brand_color || '#2E0854',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}>
                  <Ionicons name="color-palette" size={22} color="#FFFFFF" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 18, fontWeight: '900', color: '#0F172A' }}>
                    Email Template Builder & Live Preview
                  </Text>
                  <Text style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>
                    Customize the header banner, badge, greeting, message, all box rows, button, and footer — or click directly inside the preview to edit.
                  </Text>
                </View>
              </View>
              <TouchableOpacity
                onPress={() => setIsTemplateModalOpen(false)}
                accessibilityRole="button"
                accessibilityLabel="Close Email Template Builder"
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 18,
                  backgroundColor: '#E2E8F0',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Ionicons name="close" size={20} color="#475569" />
              </TouchableOpacity>
            </View>

            {/* Modal Body */}
            <ScrollView contentContainerStyle={{ padding: 24 }}>
              {(() => {
                const activeBrand = emailFields.email_template_brand_color || '#2E0854';
                const activePreset = EMAIL_SCENARIO_PRESETS[templateScenario] || EMAIL_SCENARIO_PRESETS.published;
                const resolvedLogoUri = resolvePublicAssetUrl(emailFields.email_template_logo_url) || emailFields.email_template_logo_url;
                const resolvedLogoSrc = resolvedLogoUri
                  ? { uri: resolvedLogoUri }
                  : require('../../../assets/images/jmc_logo.png');
                const resolvedBannerUri = resolvePublicAssetUrl(emailFields.email_template_banner_url) || emailFields.email_template_banner_url;
                const resolvedBannerSrc = resolvedBannerUri
                  ? { uri: resolvedBannerUri }
                  : require('../../../assets/images/email_header_campus.jpg');
                const resolvedContentImgUri = resolvePublicAssetUrl(emailFields.email_template_content_image_url) || emailFields.email_template_content_image_url;
                const isFullBannerMode = emailFields.email_template_banner_mode === 'full_image' && Boolean(resolvedBannerUri);

                return (
                  <View style={{
                    flexDirection: isLargeScreen ? 'row' : 'column',
                    gap: 24,
                    alignItems: 'flex-start',
                  }}>
                    {/* LEFT COLUMN: STRUCTURED FORM EDITOR */}
                    <View style={{ flex: 1, width: '100%', gap: 18 }}>
                      {/* Scenario Presets */}
                      <View style={{
                        padding: 14,
                        backgroundColor: '#F8FAFC',
                        borderRadius: 12,
                        borderWidth: 1,
                        borderColor: '#E2E8F0',
                        gap: 10,
                      }}>
                        <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#1E293B' }}>
                          Load Scenario Preset
                        </Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                          {(Object.keys(EMAIL_SCENARIO_PRESETS) as EmailScenarioKey[]).map((key) => {
                            const item = EMAIL_SCENARIO_PRESETS[key];
                            const selected = templateScenario === key;
                            return (
                              <TouchableOpacity
                                key={key}
                                onPress={() => handleApplyScenarioPreset(key)}
                                style={{
                                  paddingHorizontal: 11,
                                  paddingVertical: 6,
                                  borderRadius: 16,
                                  borderWidth: 1,
                                  borderColor: selected ? activeBrand : '#CBD5E1',
                                  backgroundColor: selected ? activeBrand : '#FFFFFF',
                                }}
                              >
                                <Text style={{
                                  fontSize: 11.5,
                                  fontWeight: selected ? '800' : '600',
                                  color: selected ? '#FFFFFF' : '#475569',
                                }}>
                                  {item.label}
                                </Text>
                              </TouchableOpacity>
                            );
                          })}
                        </View>
                      </View>

                      {/* Section 1: Header Banner & Branding */}
                      <View style={{
                        padding: 16,
                        backgroundColor: '#FFFFFF',
                        borderRadius: 12,
                        borderWidth: 1,
                        borderColor: '#E2E8F0',
                        gap: 12,
                      }}>
                        <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#0F172A' }}>
                          1. Header Banner & Branding
                        </Text>

                        <View style={{ gap: 5 }}>
                          <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569' }}>
                            Header Title / Institution Name
                          </Text>
                          <View style={{
                            minHeight: 40,
                            borderRadius: 8,
                            borderWidth: 1,
                            borderColor: '#CBD5E1',
                            backgroundColor: '#FFFFFF',
                            paddingHorizontal: 12,
                            justifyContent: 'center',
                          }}>
                            <TextInput
                              style={{ fontSize: 13, color: '#0F172A', outlineStyle: 'none' } as any}
                              value={emailFields.email_template_header_title}
                              onChangeText={v => setEmailFields(p => ({ ...p, email_template_header_title: v }))}
                              placeholder="Jose Maria College Foundation, Inc."
                              placeholderTextColor="#94A3B8"
                            />
                          </View>
                        </View>

                        <View style={{ gap: 5 }}>
                          <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569' }}>
                            Header Subtitle / Tagline
                          </Text>
                          <View style={{
                            minHeight: 40,
                            borderRadius: 8,
                            borderWidth: 1,
                            borderColor: '#CBD5E1',
                            backgroundColor: '#FFFFFF',
                            paddingHorizontal: 12,
                            justifyContent: 'center',
                          }}>
                            <TextInput
                              style={{ fontSize: 13, color: '#0F172A', outlineStyle: 'none' } as any}
                              value={emailFields.email_template_header_subtitle}
                              onChangeText={v => setEmailFields(p => ({ ...p, email_template_header_subtitle: v }))}
                              placeholder="Assured • Consistent • Quality Education"
                              placeholderTextColor="#94A3B8"
                            />
                          </View>
                        </View>

                        {/* Brand Accent & Button Color */}
                        <View style={{ gap: 6 }}>
                          <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569' }}>
                            Brand & Button Color
                          </Text>
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                            {[
                              { name: 'JMC Deep Purple', hex: '#2E0854' },
                              { name: 'Royal Purple', hex: '#4C1D95' },
                              { name: 'Violet', hex: '#7C3AED' },
                              { name: 'JMC Maroon', hex: '#800000' },
                              { name: 'Deep Navy', hex: '#1E3A8A' },
                              { name: 'Emerald', hex: '#059669' },
                            ].map(color => {
                              const isSelected = activeBrand.toLowerCase() === color.hex.toLowerCase();
                              return (
                                <TouchableOpacity
                                  key={color.hex}
                                  onPress={() => setEmailFields(p => ({ ...p, email_template_brand_color: color.hex }))}
                                  style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 6,
                                    paddingHorizontal: 10,
                                    paddingVertical: 6,
                                    borderRadius: 18,
                                    borderWidth: 1.5,
                                    borderColor: isSelected ? color.hex : '#E2E8F0',
                                    backgroundColor: isSelected ? `${color.hex}15` : '#FFFFFF',
                                  }}
                                >
                                  <View style={{
                                    width: 12,
                                    height: 12,
                                    borderRadius: 6,
                                    backgroundColor: color.hex,
                                  }} />
                                  <Text style={{
                                    fontSize: 11.5,
                                    fontWeight: isSelected ? '800' : '600',
                                    color: isSelected ? color.hex : '#475569',
                                  }}>
                                    {color.name}
                                  </Text>
                                </TouchableOpacity>
                              );
                            })}
                          </View>
                          <View style={{
                            minHeight: 40,
                            borderRadius: 8,
                            borderWidth: 1,
                            borderColor: '#CBD5E1',
                            backgroundColor: '#FFFFFF',
                            flexDirection: 'row',
                            alignItems: 'center',
                            paddingHorizontal: 12,
                            gap: 8,
                          }}>
                            <View style={{
                              width: 18,
                              height: 18,
                              borderRadius: 9,
                              backgroundColor: activeBrand,
                              borderWidth: 1,
                              borderColor: '#CBD5E1',
                            }} />
                            <TextInput
                              style={{ flex: 1, fontSize: 13, color: '#0F172A', outlineStyle: 'none' } as any}
                              value={emailFields.email_template_brand_color}
                              onChangeText={v => setEmailFields(p => ({ ...p, email_template_brand_color: v }))}
                              placeholder="#2E0854"
                              placeholderTextColor="#94A3B8"
                              autoCapitalize="characters"
                            />
                          </View>
                        </View>

                        {/* Header Banner Picture Upload & Display Mode */}
                        <View style={{ gap: 8 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                            <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569' }}>
                              Header Banner Picture (Background / Full Banner)
                            </Text>
                            {emailFields.email_template_banner_url ? (
                              <TouchableOpacity
                                onPress={() => handleRemoveEmailImage('banner')}
                                disabled={uploadingEmailImageType === 'banner'}
                                style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                              >
                                <Ionicons name="trash-outline" size={13} color="#EF4444" />
                                <Text style={{ fontSize: 12, fontWeight: '700', color: '#EF4444' }}>Reset to Default</Text>
                              </TouchableOpacity>
                            ) : null}
                          </View>

                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                            <TouchableOpacity
                              onPress={() => handleUploadEmailImage('banner')}
                              disabled={uploadingEmailImageType === 'banner'}
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 8,
                                backgroundColor: activeBrand,
                                paddingHorizontal: 14,
                                paddingVertical: 9,
                                borderRadius: 8,
                                opacity: uploadingEmailImageType === 'banner' ? 0.7 : 1,
                              }}
                            >
                              {uploadingEmailImageType === 'banner' ? (
                                <ActivityIndicator size="small" color="#FFFFFF" />
                              ) : (
                                <Ionicons name="image-outline" size={15} color="#FFFFFF" />
                              )}
                              <Text style={{ color: '#FFFFFF', fontSize: 12.5, fontWeight: '700' }}>
                                {uploadingEmailImageType === 'banner' ? 'Uploading...' : 'Upload Banner Picture'}
                              </Text>
                            </TouchableOpacity>
                            <View style={{
                              flex: 1,
                              minHeight: 38,
                              borderRadius: 8,
                              borderWidth: 1,
                              borderColor: '#CBD5E1',
                              backgroundColor: '#FFFFFF',
                              paddingHorizontal: 10,
                              justifyContent: 'center',
                            }}>
                              <TextInput
                                style={{ fontSize: 12.5, color: '#0F172A', outlineStyle: 'none' } as any}
                                value={emailFields.email_template_banner_url}
                                onChangeText={v => setEmailFields(p => ({ ...p, email_template_banner_url: v }))}
                                placeholder="Default Campus Photo (or paste HTTPS picture URL)"
                                placeholderTextColor="#94A3B8"
                                autoCapitalize="none"
                              />
                            </View>
                          </View>

                          {/* Banner Display Mode */}
                          <View style={{ flexDirection: 'row', gap: 8, marginTop: 2 }}>
                            {[
                              { id: 'overlay', label: 'Banner + Text Overlay' },
                              { id: 'full_image', label: 'Full Picture Only' },
                            ].map((modeOpt) => {
                              const selected = (emailFields.email_template_banner_mode || 'overlay') === modeOpt.id;
                              return (
                                <TouchableOpacity
                                  key={modeOpt.id}
                                  onPress={() => setEmailFields(p => ({ ...p, email_template_banner_mode: modeOpt.id }))}
                                  style={{
                                    flex: 1,
                                    paddingVertical: 7,
                                    paddingHorizontal: 10,
                                    borderRadius: 7,
                                    borderWidth: 1,
                                    borderColor: selected ? activeBrand : '#CBD5E1',
                                    backgroundColor: selected ? `${activeBrand}12` : '#F8FAFC',
                                    alignItems: 'center',
                                  }}
                                >
                                  <Text style={{
                                    fontSize: 11.5,
                                    fontWeight: selected ? '800' : '600',
                                    color: selected ? activeBrand : '#475569',
                                  }}>
                                    {modeOpt.label}
                                  </Text>
                                </TouchableOpacity>
                              );
                            })}
                          </View>
                        </View>

                        {/* Logo Seal Upload */}
                        <View style={{ gap: 6 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                            <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569' }}>
                              Header Seal / Logo Image
                            </Text>
                            {emailFields.email_template_logo_url ? (
                              <TouchableOpacity
                                onPress={() => handleRemoveEmailImage('logo')}
                                disabled={uploadingEmailImageType === 'logo'}
                                style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                              >
                                <Ionicons name="trash-outline" size={13} color="#EF4444" />
                                <Text style={{ fontSize: 12, fontWeight: '700', color: '#EF4444' }}>Reset to Default</Text>
                              </TouchableOpacity>
                            ) : null}
                          </View>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                            <TouchableOpacity
                              onPress={() => handleUploadEmailImage('logo')}
                              disabled={uploadingEmailImageType === 'logo'}
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 8,
                                backgroundColor: '#0F172A',
                                paddingHorizontal: 14,
                                paddingVertical: 9,
                                borderRadius: 8,
                                opacity: uploadingEmailImageType === 'logo' ? 0.7 : 1,
                              }}
                            >
                              {uploadingEmailImageType === 'logo' ? (
                                <ActivityIndicator size="small" color="#FFFFFF" />
                              ) : (
                                <Ionicons name="cloud-upload-outline" size={15} color="#FFFFFF" />
                              )}
                              <Text style={{ color: '#FFFFFF', fontSize: 12.5, fontWeight: '700' }}>
                                {uploadingEmailImageType === 'logo' ? 'Uploading...' : 'Upload Logo File'}
                              </Text>
                            </TouchableOpacity>
                            <View style={{
                              flex: 1,
                              minHeight: 38,
                              borderRadius: 8,
                              borderWidth: 1,
                              borderColor: '#CBD5E1',
                              backgroundColor: '#FFFFFF',
                              paddingHorizontal: 10,
                              justifyContent: 'center',
                            }}>
                              <TextInput
                                style={{ fontSize: 12.5, color: '#0F172A', outlineStyle: 'none' } as any}
                                value={emailFields.email_template_logo_url}
                                onChangeText={v => setEmailFields(p => ({ ...p, email_template_logo_url: v }))}
                                placeholder="Default JMCFI Seal (or paste HTTPS logo URL)"
                                placeholderTextColor="#94A3B8"
                                autoCapitalize="none"
                              />
                            </View>
                          </View>
                        </View>

                        {/* Body Content Picture (Optional) */}
                        <View style={{ gap: 6 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                            <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569' }}>
                              Custom Body Picture (Optional)
                            </Text>
                            {emailFields.email_template_content_image_url ? (
                              <TouchableOpacity
                                onPress={() => handleRemoveEmailImage('content')}
                                disabled={uploadingEmailImageType === 'content'}
                                style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                              >
                                <Ionicons name="trash-outline" size={13} color="#EF4444" />
                                <Text style={{ fontSize: 12, fontWeight: '700', color: '#EF4444' }}>Remove</Text>
                              </TouchableOpacity>
                            ) : null}
                          </View>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                            <TouchableOpacity
                              onPress={() => handleUploadEmailImage('content')}
                              disabled={uploadingEmailImageType === 'content'}
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 8,
                                backgroundColor: '#475569',
                                paddingHorizontal: 14,
                                paddingVertical: 9,
                                borderRadius: 8,
                                opacity: uploadingEmailImageType === 'content' ? 0.7 : 1,
                              }}
                            >
                              {uploadingEmailImageType === 'content' ? (
                                <ActivityIndicator size="small" color="#FFFFFF" />
                              ) : (
                                <Ionicons name="images-outline" size={15} color="#FFFFFF" />
                              )}
                              <Text style={{ color: '#FFFFFF', fontSize: 12.5, fontWeight: '700' }}>
                                {uploadingEmailImageType === 'content' ? 'Uploading...' : (emailFields.email_template_content_image_url ? 'Change Body Picture' : 'Add Body Picture')}
                              </Text>
                            </TouchableOpacity>
                            <View style={{
                              flex: 1,
                              minHeight: 38,
                              borderRadius: 8,
                              borderWidth: 1,
                              borderColor: '#CBD5E1',
                              backgroundColor: '#FFFFFF',
                              paddingHorizontal: 10,
                              justifyContent: 'center',
                            }}>
                              <TextInput
                                style={{ fontSize: 12.5, color: '#0F172A', outlineStyle: 'none' } as any}
                                value={emailFields.email_template_content_image_url}
                                onChangeText={v => setEmailFields(p => ({ ...p, email_template_content_image_url: v }))}
                                placeholder="Optional picture above Details Box (upload or HTTPS URL)"
                                placeholderTextColor="#94A3B8"
                                autoCapitalize="none"
                              />
                            </View>
                          </View>
                        </View>
                      </View>

                      {/* Section 2: Status Badge, Greeting & Body Text */}
                      <View style={{
                        padding: 16,
                        backgroundColor: '#FFFFFF',
                        borderRadius: 12,
                        borderWidth: 1,
                        borderColor: '#E2E8F0',
                        gap: 12,
                      }}>
                        <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#0F172A' }}>
                          2. Badge, Greeting & Body Text
                        </Text>

                        <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
                          <View style={{ flex: 1, minWidth: 180, gap: 5 }}>
                            <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569' }}>
                              Status Pill Badge
                            </Text>
                            <View style={{
                              minHeight: 40,
                              borderRadius: 8,
                              borderWidth: 1,
                              borderColor: '#CBD5E1',
                              paddingHorizontal: 10,
                              justifyContent: 'center',
                            }}>
                              <TextInput
                                style={{ fontSize: 12.5, color: '#0F172A', outlineStyle: 'none' } as any}
                                value={emailFields.email_template_status_badge}
                                onChangeText={v => setEmailFields(p => ({ ...p, email_template_status_badge: v }))}
                                placeholder="PUBLISHED — SOCIAL MEDIA"
                                placeholderTextColor="#94A3B8"
                              />
                            </View>
                          </View>

                          <View style={{ flex: 1, minWidth: 160, gap: 5 }}>
                            <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569' }}>
                              Greeting Heading
                            </Text>
                            <View style={{
                              minHeight: 40,
                              borderRadius: 8,
                              borderWidth: 1,
                              borderColor: '#CBD5E1',
                              paddingHorizontal: 10,
                              justifyContent: 'center',
                            }}>
                              <TextInput
                                style={{ fontSize: 12.5, color: '#0F172A', outlineStyle: 'none' } as any}
                                value={emailFields.email_template_greeting}
                                onChangeText={v => setEmailFields(p => ({ ...p, email_template_greeting: v }))}
                                placeholder="Hello System,"
                                placeholderTextColor="#94A3B8"
                              />
                            </View>
                          </View>
                        </View>

                        <View style={{ gap: 5 }}>
                          <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569' }}>
                            Body Message / Intro Text
                          </Text>
                          <View style={{
                            minHeight: 64,
                            borderRadius: 8,
                            borderWidth: 1,
                            borderColor: '#CBD5E1',
                            padding: 10,
                          }}>
                            <TextInput
                              style={{ fontSize: 13, color: '#0F172A', outlineStyle: 'none', minHeight: 44 } as any}
                              value={emailFields.email_template_body_message}
                              onChangeText={v => setEmailFields(p => ({ ...p, email_template_body_message: v }))}
                              placeholder="The following post has been successfully published to the target institutional platforms."
                              placeholderTextColor="#94A3B8"
                              multiline
                            />
                          </View>
                        </View>
                      </View>

                      {/* Section 3: Details Box Rows ("The All Box") */}
                      <View style={{
                        padding: 16,
                        backgroundColor: '#FFFFFF',
                        borderRadius: 12,
                        borderWidth: 1,
                        borderColor: '#E2E8F0',
                        gap: 10,
                      }}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#0F172A' }}>
                            3. Details Box Rows ({parsedTemplateRows.length})
                          </Text>
                          <View style={{ flexDirection: 'row', gap: 8 }}>
                            <TouchableOpacity
                              onPress={() => updateTemplateRows(DEFAULT_EMAIL_TEMPLATE_ROWS)}
                              style={{
                                paddingHorizontal: 10,
                                paddingVertical: 5,
                                borderRadius: 6,
                                borderWidth: 1,
                                borderColor: '#CBD5E1',
                                backgroundColor: '#F8FAFC',
                              }}
                            >
                              <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#475569' }}>
                                Reset Default Rows
                              </Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              onPress={() => updateTemplateRows([...parsedTemplateRows, { label: 'New Field', value: 'Details value' }])}
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                paddingHorizontal: 10,
                                paddingVertical: 5,
                                borderRadius: 6,
                                backgroundColor: activeBrand,
                              }}
                            >
                              <Ionicons name="add" size={14} color="#FFFFFF" />
                              <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#FFFFFF' }}>
                                Add Row
                              </Text>
                            </TouchableOpacity>
                          </View>
                        </View>

                        <View style={{ gap: 8 }}>
                          {parsedTemplateRows.map((row, idx) => (
                            <View key={idx} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                              <View style={{
                                flex: 0.85,
                                minHeight: 36,
                                borderRadius: 6,
                                borderWidth: 1,
                                borderColor: '#CBD5E1',
                                backgroundColor: '#F8FAFC',
                                paddingHorizontal: 10,
                                justifyContent: 'center',
                              }}>
                                <TextInput
                                  style={{ fontSize: 12.5, fontWeight: '700', color: '#0F172A', outlineStyle: 'none' } as any}
                                  value={row.label}
                                  onChangeText={val =>
                                    updateTemplateRows(parsedTemplateRows.map((r, i) => (i === idx ? { ...r, label: val } : r)))
                                  }
                                  placeholder="Field Label"
                                  placeholderTextColor="#94A3B8"
                                />
                              </View>
                              <View style={{
                                flex: 1.15,
                                minHeight: 36,
                                borderRadius: 6,
                                borderWidth: 1,
                                borderColor: '#CBD5E1',
                                backgroundColor: '#FFFFFF',
                                paddingHorizontal: 10,
                                justifyContent: 'center',
                              }}>
                                <TextInput
                                  style={{ fontSize: 12.5, color: '#334155', outlineStyle: 'none' } as any}
                                  value={row.value}
                                  onChangeText={val =>
                                    updateTemplateRows(parsedTemplateRows.map((r, i) => (i === idx ? { ...r, value: val } : r)))
                                  }
                                  placeholder="Field Value"
                                  placeholderTextColor="#94A3B8"
                                />
                              </View>
                              <TouchableOpacity
                                onPress={() => {
                                  if (parsedTemplateRows.length > 1) {
                                    updateTemplateRows(parsedTemplateRows.filter((_, i) => i !== idx));
                                  }
                                }}
                                disabled={parsedTemplateRows.length <= 1}
                                accessibilityRole="button"
                                accessibilityLabel={`Remove row ${row.label || idx + 1}`}
                                style={{
                                  width: 30,
                                  height: 30,
                                  borderRadius: 6,
                                  backgroundColor: parsedTemplateRows.length > 1 ? '#FEE2E2' : '#F1F5F9',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                }}
                              >
                                <Ionicons name="close" size={15} color={parsedTemplateRows.length > 1 ? '#DC2626' : '#CBD5E1'} />
                              </TouchableOpacity>
                            </View>
                          ))}
                        </View>
                      </View>

                      {/* Section 4: Action Button & Footer */}
                      <View style={{
                        padding: 16,
                        backgroundColor: '#FFFFFF',
                        borderRadius: 12,
                        borderWidth: 1,
                        borderColor: '#E2E8F0',
                        gap: 12,
                      }}>
                        <Text style={{ fontSize: 13.5, fontWeight: '800', color: '#0F172A' }}>
                          4. Action Button & Footer Text
                        </Text>

                        <View style={{ gap: 5 }}>
                          <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569' }}>
                            Action Button Text
                          </Text>
                          <View style={{
                            minHeight: 40,
                            borderRadius: 8,
                            borderWidth: 1,
                            borderColor: '#CBD5E1',
                            paddingHorizontal: 12,
                            justifyContent: 'center',
                          }}>
                            <TextInput
                              style={{ fontSize: 13, color: '#0F172A', outlineStyle: 'none' } as any}
                              value={emailFields.email_template_button_text}
                              onChangeText={v => setEmailFields(p => ({ ...p, email_template_button_text: v }))}
                              placeholder="View in Dashboard"
                              placeholderTextColor="#94A3B8"
                            />
                          </View>
                        </View>

                        <View style={{ gap: 5 }}>
                          <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569' }}>
                            Footer Copyright & Address
                          </Text>
                          <View style={{
                            minHeight: 54,
                            borderRadius: 8,
                            borderWidth: 1,
                            borderColor: '#CBD5E1',
                            padding: 10,
                          }}>
                            <TextInput
                              style={{ fontSize: 12.5, color: '#0F172A', outlineStyle: 'none' } as any}
                              value={emailFields.email_template_footer_text}
                              onChangeText={v => setEmailFields(p => ({ ...p, email_template_footer_text: v }))}
                              placeholder="© 2026 Jose Maria College Foundation, Inc. All rights reserved."
                              placeholderTextColor="#94A3B8"
                              multiline
                            />
                          </View>
                        </View>
                      </View>
                    </View>

                    {/* RIGHT COLUMN: LIVE INTERACTIVE EMAIL PREVIEW */}
                    <View style={{
                      flex: 1.15,
                      width: '100%',
                      backgroundColor: '#F8FAFC',
                      borderRadius: 14,
                      borderWidth: 1,
                      borderColor: '#E2E8F0',
                      overflow: 'hidden',
                    }}>
                      {/* Preview Client Chrome */}
                      <View style={{
                        paddingHorizontal: 16,
                        paddingVertical: 11,
                        backgroundColor: '#0F172A',
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: '#EF4444' }} />
                          <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: '#F59E0B' }} />
                          <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: '#10B981' }} />
                          <Text style={{ fontSize: 12, fontWeight: '700', color: '#E2E8F0', marginLeft: 8 }}>
                            Live Email Preview
                          </Text>
                        </View>
                        <Text style={{ fontSize: 11, color: '#94A3B8' }}>
                          Click any field to edit directly
                        </Text>
                      </View>

                      {/* Email Body Canvas */}
                      <View style={{ padding: 20, backgroundColor: '#F1F5F9', alignItems: 'center' }}>
                        {/* Exact Institutional Email Card */}
                        <View style={{
                          width: '100%',
                          maxWidth: 480,
                          backgroundColor: '#FFFFFF',
                          borderRadius: 14,
                          overflow: 'hidden',
                          borderWidth: 1,
                          borderColor: '#E2E8F0',
                          shadowColor: '#000',
                          shadowOffset: { width: 0, height: 4 },
                          shadowOpacity: 0.06,
                          shadowRadius: 14,
                          elevation: 3,
                        }}>
                          {/* Campus Banner Header (Editable picture, seal & text directly) */}
                          <View style={{
                            position: 'relative',
                            overflow: 'hidden',
                            backgroundColor: activeBrand,
                            minHeight: isFullBannerMode ? 136 : 116,
                            justifyContent: 'center',
                            paddingHorizontal: 22,
                            paddingVertical: 18,
                          }}>
                            <Image
                              source={resolvedBannerSrc}
                              style={{
                                position: 'absolute',
                                top: 0,
                                left: 0,
                                right: 0,
                                bottom: 0,
                                width: '100%',
                                height: '100%',
                              }}
                              resizeMode="cover"
                            />

                            {/* Floating Banner Picture Controls */}
                            <View style={{
                              position: 'absolute',
                              top: 8,
                              right: 8,
                              zIndex: 5,
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 6,
                            }}>
                              <TouchableOpacity
                                onPress={() => handleUploadEmailImage('banner')}
                                disabled={uploadingEmailImageType === 'banner'}
                                accessibilityRole="button"
                                accessibilityLabel="Change Banner Picture"
                                style={{
                                  flexDirection: 'row',
                                  alignItems: 'center',
                                  gap: 5,
                                  backgroundColor: 'rgba(15, 23, 42, 0.72)',
                                  paddingHorizontal: 9,
                                  paddingVertical: 5,
                                  borderRadius: 999,
                                  borderWidth: 1,
                                  borderColor: 'rgba(255, 255, 255, 0.25)',
                                }}
                              >
                                <Ionicons name="image-outline" size={12} color="#FFFFFF" />
                                <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#FFFFFF' }}>
                                  {uploadingEmailImageType === 'banner' ? 'Uploading...' : 'Change Banner Picture'}
                                </Text>
                              </TouchableOpacity>

                              {emailFields.email_template_banner_url ? (
                                <TouchableOpacity
                                  onPress={() => handleRemoveEmailImage('banner')}
                                  disabled={uploadingEmailImageType === 'banner'}
                                  accessibilityRole="button"
                                  accessibilityLabel="Reset Banner Picture"
                                  style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 3,
                                    backgroundColor: 'rgba(15, 23, 42, 0.72)',
                                    paddingHorizontal: 8,
                                    paddingVertical: 5,
                                    borderRadius: 999,
                                    borderWidth: 1,
                                    borderColor: 'rgba(255, 255, 255, 0.25)',
                                  }}
                                >
                                  <Ionicons name="refresh-outline" size={11} color="#FFFFFF" />
                                  <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#FFFFFF' }}>Reset</Text>
                                </TouchableOpacity>
                              ) : null}
                            </View>

                            {!isFullBannerMode && (
                              <>
                                <View style={{
                                  position: 'absolute',
                                  top: 0,
                                  left: 0,
                                  right: 0,
                                  bottom: 0,
                                  backgroundColor: activeBrand,
                                  opacity: 0.46,
                                }} />
                                <View style={{
                                  flexDirection: 'row',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  gap: 14,
                                  zIndex: 2,
                                }}>
                                  <TouchableOpacity
                                    onPress={() => handleUploadEmailImage('logo')}
                                    activeOpacity={0.8}
                                    accessibilityRole="button"
                                    accessibilityLabel="Change Header Seal Logo"
                                    style={{ position: 'relative' }}
                                  >
                                    <Image
                                      source={resolvedLogoSrc}
                                      style={{
                                        width: 58,
                                        height: 58,
                                        borderRadius: 8,
                                      }}
                                      resizeMode="contain"
                                    />
                                    <View style={{
                                      position: 'absolute',
                                      bottom: -3,
                                      right: -3,
                                      width: 20,
                                      height: 20,
                                      borderRadius: 10,
                                      backgroundColor: '#0F172A',
                                      borderWidth: 1.5,
                                      borderColor: '#FFFFFF',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                    }}>
                                      <Ionicons name="camera-outline" size={11} color="#FFFFFF" />
                                    </View>
                                  </TouchableOpacity>
                                  <View style={{ flex: 1, minWidth: 0 }}>
                                <TextInput
                                  style={{
                                    color: '#FFFFFF',
                                    fontSize: 16,
                                    fontWeight: '800',
                                    padding: 0,
                                    textShadowColor: 'rgba(15, 23, 42, 0.55)',
                                    textShadowOffset: { width: 0, height: 1 },
                                    textShadowRadius: 4,
                                    outlineStyle: 'none',
                                  } as any}
                                  value={emailFields.email_template_header_title}
                                  onChangeText={v => setEmailFields(p => ({ ...p, email_template_header_title: v }))}
                                  placeholder="Jose Maria College Foundation, Inc."
                                  placeholderTextColor="rgba(255,255,255,0.65)"
                                />
                                <TextInput
                                  style={{
                                    color: '#F8FAFC',
                                    fontSize: 11.5,
                                    fontWeight: '600',
                                    marginTop: 3,
                                    padding: 0,
                                    letterSpacing: 0.3,
                                    textShadowColor: 'rgba(15, 23, 42, 0.55)',
                                    textShadowOffset: { width: 0, height: 1 },
                                    textShadowRadius: 3,
                                    outlineStyle: 'none',
                                  } as any}
                                  value={emailFields.email_template_header_subtitle}
                                  onChangeText={v => setEmailFields(p => ({ ...p, email_template_header_subtitle: v }))}
                                  placeholder="Assured • Consistent • Quality Education"
                                  placeholderTextColor="rgba(255,255,255,0.6)"
                                />
                                  </View>
                                </View>
                              </>
                            )}
                          </View>

                          {/* Main Content Body */}
                          <View style={{ paddingHorizontal: 22, paddingTop: 22, paddingBottom: 18 }}>
                            {/* Status Pill Badge (Editable) */}
                            <View style={{
                              alignSelf: 'flex-start',
                              backgroundColor: activePreset.badgeBg,
                              borderRadius: 9999,
                              paddingHorizontal: 14,
                              paddingVertical: 5,
                              marginBottom: 14,
                            }}>
                              <TextInput
                                style={{
                                  fontSize: 11,
                                  fontWeight: '800',
                                  color: activePreset.badgeText,
                                  letterSpacing: 0.6,
                                  textTransform: 'uppercase',
                                  padding: 0,
                                  width: Math.min(390, Math.max(180, (emailFields.email_template_status_badge?.length || 24) * 8 + 12)),
                                  outlineStyle: 'none',
                                } as any}
                                value={emailFields.email_template_status_badge}
                                onChangeText={v => setEmailFields(p => ({ ...p, email_template_status_badge: v }))}
                                placeholder="PUBLISHED — SOCIAL MEDIA"
                                placeholderTextColor="#7C3AED"
                              />
                            </View>

                            {/* Greeting (Editable) */}
                            <TextInput
                              style={{
                                fontSize: 17,
                                fontWeight: '800',
                                color: '#0F172A',
                                letterSpacing: -0.2,
                                marginBottom: 8,
                                padding: 0,
                                outlineStyle: 'none',
                              } as any}
                              value={emailFields.email_template_greeting}
                              onChangeText={v => setEmailFields(p => ({ ...p, email_template_greeting: v }))}
                              placeholder="Hello System,"
                              placeholderTextColor="#94A3B8"
                            />

                            {/* Body Intro Text (Editable) */}
                            <TextInput
                              style={{
                                fontSize: 13.5,
                                lineHeight: 20,
                                color: '#334155',
                                marginBottom: 18,
                                padding: 0,
                                minHeight: 42,
                                outlineStyle: 'none',
                              } as any}
                              multiline
                              value={emailFields.email_template_body_message}
                              onChangeText={v => setEmailFields(p => ({ ...p, email_template_body_message: v }))}
                              placeholder="The following post has been successfully published to the target institutional platforms."
                              placeholderTextColor="#94A3B8"
                            />

                            {/* Custom Body / Template Picture Block */}
                            {resolvedContentImgUri ? (
                              <View style={{
                                position: 'relative',
                                borderRadius: 8,
                                overflow: 'hidden',
                                borderWidth: 1,
                                borderColor: '#EEF2F6',
                                marginBottom: 18,
                                backgroundColor: '#F8FAFC',
                              }}>
                                <Image
                                  source={{ uri: resolvedContentImgUri }}
                                  style={{ width: '100%', height: 180 }}
                                  resizeMode="cover"
                                />
                                <View style={{
                                  position: 'absolute',
                                  top: 8,
                                  right: 8,
                                  flexDirection: 'row',
                                  gap: 6,
                                }}>
                                  <TouchableOpacity
                                    onPress={() => handleUploadEmailImage('content')}
                                    disabled={uploadingEmailImageType === 'content'}
                                    style={{
                                      flexDirection: 'row',
                                      alignItems: 'center',
                                      gap: 4,
                                      backgroundColor: 'rgba(15, 23, 42, 0.75)',
                                      paddingHorizontal: 9,
                                      paddingVertical: 5,
                                      borderRadius: 999,
                                    }}
                                  >
                                    <Ionicons name="camera-outline" size={12} color="#FFFFFF" />
                                    <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#FFFFFF' }}>
                                      Change Picture
                                    </Text>
                                  </TouchableOpacity>
                                  <TouchableOpacity
                                    onPress={() => handleRemoveEmailImage('content')}
                                    disabled={uploadingEmailImageType === 'content'}
                                    style={{
                                      flexDirection: 'row',
                                      alignItems: 'center',
                                      gap: 3,
                                      backgroundColor: 'rgba(220, 38, 38, 0.85)',
                                      paddingHorizontal: 8,
                                      paddingVertical: 5,
                                      borderRadius: 999,
                                    }}
                                  >
                                    <Ionicons name="close" size={12} color="#FFFFFF" />
                                    <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#FFFFFF' }}>Remove</Text>
                                  </TouchableOpacity>
                                </View>
                              </View>
                            ) : (
                              <TouchableOpacity
                                onPress={() => handleUploadEmailImage('content')}
                                disabled={uploadingEmailImageType === 'content'}
                                activeOpacity={0.75}
                                style={{
                                  borderWidth: 1.5,
                                  borderStyle: 'dashed',
                                  borderColor: '#CBD5E1',
                                  borderRadius: 8,
                                  backgroundColor: '#F8FAFC',
                                  paddingVertical: 11,
                                  marginBottom: 18,
                                  flexDirection: 'row',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  gap: 7,
                                }}
                              >
                                <Ionicons name="image-outline" size={15} color={activeBrand} />
                                <Text style={{ fontSize: 12, fontWeight: '700', color: activeBrand }}>
                                  {uploadingEmailImageType === 'content' ? 'Uploading Picture...' : '+ Add Picture to Email'}
                                </Text>
                              </TouchableOpacity>
                            )}

                            {/* Details Card Box ("The All Box" - Editable rows directly) */}
                            <View style={{
                              backgroundColor: '#F8FAFC',
                              borderWidth: 1,
                              borderColor: '#EEF2F6',
                              borderRadius: 8,
                              overflow: 'hidden',
                              marginBottom: 20,
                            }}>
                              {parsedTemplateRows.map((row, idx) => {
                                const isLast = idx === parsedTemplateRows.length - 1;
                                return (
                                  <View
                                    key={idx}
                                    style={{
                                      flexDirection: 'row',
                                      alignItems: 'center',
                                      paddingVertical: 10,
                                      paddingHorizontal: 14,
                                      borderBottomWidth: isLast ? 0 : 1,
                                      borderBottomColor: '#EEF2F6',
                                      gap: 8,
                                    }}
                                  >
                                    <TextInput
                                      style={{
                                        width: '36%',
                                        fontSize: 13,
                                        fontWeight: '700',
                                        color: '#0F172A',
                                        padding: 0,
                                        outlineStyle: 'none',
                                      } as any}
                                      value={row.label}
                                      onChangeText={val =>
                                        updateTemplateRows(parsedTemplateRows.map((r, i) => (i === idx ? { ...r, label: val } : r)))
                                      }
                                      placeholder="Label"
                                      placeholderTextColor="#94A3B8"
                                    />
                                    <TextInput
                                      style={{
                                        flex: 1,
                                        fontSize: 13,
                                        color: '#334155',
                                        padding: 0,
                                        outlineStyle: 'none',
                                      } as any}
                                      value={row.value}
                                      onChangeText={val =>
                                        updateTemplateRows(parsedTemplateRows.map((r, i) => (i === idx ? { ...r, value: val } : r)))
                                      }
                                      placeholder="Value"
                                      placeholderTextColor="#94A3B8"
                                    />
                                  </View>
                                );
                              })}
                              <TouchableOpacity
                                onPress={() => updateTemplateRows([...parsedTemplateRows, { label: 'New Field', value: 'Details value' }])}
                                style={{
                                  flexDirection: 'row',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  gap: 4,
                                  paddingVertical: 7,
                                  borderTopWidth: 1,
                                  borderTopColor: '#EEF2F6',
                                  backgroundColor: '#F1F5F9',
                                }}
                              >
                                <Ionicons name="add-circle-outline" size={14} color={activeBrand} />
                                <Text style={{ fontSize: 11.5, fontWeight: '700', color: activeBrand }}>Add Row</Text>
                              </TouchableOpacity>
                            </View>

                            {/* Centered Action Button (Editable) */}
                            <View style={{ alignItems: 'center', marginTop: 2, marginBottom: 4 }}>
                              <View style={{
                                backgroundColor: activeBrand,
                                paddingVertical: 12,
                                paddingHorizontal: 28,
                                borderRadius: 6,
                                shadowColor: activeBrand,
                                shadowOffset: { width: 0, height: 2 },
                                shadowOpacity: 0.25,
                                shadowRadius: 8,
                                elevation: 2,
                              }}>
                                <TextInput
                                  style={{
                                    color: '#FFFFFF',
                                    fontWeight: '700',
                                    fontSize: 14,
                                    textAlign: 'center',
                                    padding: 0,
                                    width: Math.min(340, Math.max(140, (emailFields.email_template_button_text?.length || 17) * 8.2 + 16)),
                                    outlineStyle: 'none',
                                  } as any}
                                  value={emailFields.email_template_button_text}
                                  onChangeText={v => setEmailFields(p => ({ ...p, email_template_button_text: v }))}
                                  placeholder="View in Dashboard"
                                  placeholderTextColor="rgba(255,255,255,0.65)"
                                />
                              </View>
                            </View>
                          </View>

                          {/* Footer Copyright (Editable) */}
                          <View style={{
                            paddingVertical: 16,
                            paddingHorizontal: 20,
                            backgroundColor: '#F8FAFC',
                            borderTopWidth: 1,
                            borderTopColor: '#EEF2F6',
                            alignItems: 'center',
                          }}>
                            <TextInput
                              style={{
                                width: '100%',
                                fontSize: 11,
                                color: '#64748B',
                                textAlign: 'center',
                                padding: 0,
                                outlineStyle: 'none',
                              } as any}
                              value={emailFields.email_template_footer_text}
                              onChangeText={v => setEmailFields(p => ({ ...p, email_template_footer_text: v }))}
                              placeholder="© 2026 Jose Maria College Foundation, Inc. All rights reserved."
                              placeholderTextColor="#94A3B8"
                            />
                          </View>
                        </View>
                      </View>
                    </View>
                  </View>
                );
              })()}
            </ScrollView>

            {/* Modal Footer Actions */}
            <View style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center',
              paddingHorizontal: 24,
              paddingVertical: 16,
              borderTopWidth: 1,
              borderTopColor: '#E2E8F0',
              backgroundColor: '#F8FAFC',
              gap: 12,
              flexWrap: 'wrap',
            }}>
              <TouchableOpacity
                onPress={handleTestEmail}
                disabled={testingEmail}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 8,
                  paddingHorizontal: 16,
                  paddingVertical: 10,
                  borderRadius: 8,
                  borderWidth: 1.5,
                  borderColor: emailFields.email_template_brand_color || '#2E0854',
                  backgroundColor: '#FFFFFF',
                  opacity: testingEmail ? 0.6 : 1,
                }}
              >
                <Ionicons name="paper-plane-outline" size={18} color={emailFields.email_template_brand_color || '#2E0854'} />
                <Text style={{ fontSize: 13, fontWeight: '800', color: emailFields.email_template_brand_color || '#2E0854' }}>
                  {testingEmail ? 'Sending Test...' : 'Send Test Email'}
                </Text>
              </TouchableOpacity>

              <View style={{ flexDirection: 'row', gap: 12 }}>
                <TouchableOpacity
                  onPress={() => setIsTemplateModalOpen(false)}
                  style={{
                    paddingHorizontal: 16,
                    paddingVertical: 10,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: '#CBD5E1',
                    backgroundColor: '#FFFFFF',
                  }}
                >
                  <Text style={{ fontSize: 13, fontWeight: '700', color: '#475569' }}>Close</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  onPress={async () => {
                    await handleSaveEmailSettings();
                    setIsTemplateModalOpen(false);
                  }}
                  disabled={savingEmail}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 8,
                    paddingHorizontal: 20,
                    paddingVertical: 10,
                    borderRadius: 8,
                    backgroundColor: emailFields.email_template_brand_color || '#2E0854',
                    opacity: savingEmail ? 0.6 : 1,
                  }}
                >
                  <Ionicons name="save-outline" size={18} color="#FFFFFF" />
                  <Text style={{ fontSize: 13, fontWeight: '800', color: '#FFFFFF' }}>
                    {savingEmail ? 'Saving...' : 'Save Template Settings'}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>
      </Modal>

      {/* ── POLICY RULES TAB ── */}
      {activeTab === 'policy-rules' && (
        <View style={styles.policyRulesContainer}>
          {/* Header Row */}
          <View style={styles.policyHeaderRow}>
            {isEditingPolicyMode ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1, minWidth: 260, flexWrap: 'wrap' }}>
                <View style={styles.editingModeBadge}>
                  <Ionicons name="pencil" size={14} color="#7C3AED" />
                  <Text style={styles.editingModeBadgeText}>Editing Mode</Text>
                </View>
                <Text style={styles.editingModeSubText}>Make changes to the policy rules. Don't forget to save your changes.</Text>
              </View>
            ) : (
              <View style={{ flex: 1, minWidth: 260 }}>
                <Text style={styles.policyMainTitle}>POLICY RULES</Text>
                <Text style={styles.policySubTitle}>Guidelines for publishing official school website content.</Text>
              </View>
            )}

            <View style={styles.policyHeaderActions}>
              {isEditingPolicyMode ? (
                <>
                  <TouchableOpacity
                    style={styles.cancelEditBtn}
                    onPress={() => {
                      if (policySections) setEditableSections(JSON.parse(JSON.stringify(policySections)));
                      setIsEditingPolicyMode(false);
                    }}
                  >
                    <Ionicons name="arrow-back" size={15} color="#7C3AED" />
                    <Text style={styles.cancelEditBtnText}>CANCEL EDIT</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.saveChangesBtn}
                    onPress={async () => {
                      const success = await updatePolicy(editableEffectiveDate, editableLastUpdatedDate, editableSections);
                      if (success) {
                        setIsEditingPolicyMode(false);
                        Alert.alert('Success', 'Policy rules saved successfully!');
                      }
                    }}
                  >
                    <Ionicons name="save-outline" size={16} color="#FFFFFF" />
                    <Text style={styles.saveChangesBtnText}>SAVE CHANGES</Text>
                  </TouchableOpacity>
                </>
              ) : (
                <TouchableOpacity
                  style={styles.editRulesBtn}
                  onPress={() => setIsEditingPolicyMode(true)}
                >
                  <Ionicons name="create-outline" size={16} color="#7C3AED" />
                  <Text style={styles.editRulesBtnText}>EDIT RULES</Text>
                </TouchableOpacity>
              )}

              <View style={styles.policySearchBox}>
                <TextInput
                  placeholder="Search policy rules..."
                  placeholderTextColor="#9CA3AF"
                  value={policySearchQuery}
                  onChangeText={setPolicySearchQuery}
                  style={styles.policySearchInput}
                />
                <Ionicons name="search" size={16} color="#6B7280" />
              </View>
            </View>
          </View>

          {/* Render Sections matching Mockup */}
          {editableSections
            .filter((section) => {
              if (!policySearchQuery.trim()) return true;
              const query = policySearchQuery.toLowerCase();
              const titleMatch = section.title?.toLowerCase().includes(query);
              const contentMatch = section.content?.toLowerCase().includes(query);
              const bulletMatch = section.bullets?.some((b: any) =>
                b.title?.toLowerCase().includes(query) || (b.desc || b.description)?.toLowerCase().includes(query)
              );
              return titleMatch || contentMatch || bulletMatch;
            })
            .map((section, sIdx) => {
              // Parse number and clean title
              const numMatch = section.title?.match(/^(\d+)\.\s*(.*)$/);
              const secNumber = numMatch ? numMatch[1] : `${sIdx + 1}`;
              const secCleanTitle = numMatch ? numMatch[2] : section.title;

              let badgeBg = isDarkMode ? '#2563EB' : '#0B2545';
              let cardIconName: any = 'checkmark';
              let cardIconBg = isDarkMode ? '#1E293B' : '#F3E8FF';
              let cardIconColor = isDarkMode ? '#A78BFA' : '#7C3AED';
              let cardAccentColor = isDarkMode ? '#A78BFA' : '#7C3AED';

              if (secNumber === '2') {
                badgeBg = '#7C3AED';
                cardIconName = 'checkmark';
                cardIconBg = isDarkMode ? '#2E1065' : '#F3E8FF';
                cardIconColor = isDarkMode ? '#C084FC' : '#7C3AED';
                cardAccentColor = isDarkMode ? '#C084FC' : '#7C3AED';
              } else if (secNumber === '3') {
                badgeBg = '#16A34A';
                cardIconName = 'checkmark';
                cardIconBg = isDarkMode ? '#064E3B' : '#DCFCE7';
                cardIconColor = isDarkMode ? '#4ADE80' : '#16A34A';
                cardAccentColor = isDarkMode ? '#4ADE80' : '#16A34A';
              } else if (secNumber === '4') {
                badgeBg = '#DC2626';
                cardIconName = 'close';
                cardIconBg = isDarkMode ? '#7F1D1D' : '#FEE2E2';
                cardIconColor = isDarkMode ? '#F87171' : '#DC2626';
                cardAccentColor = isDarkMode ? '#F87171' : '#DC2626';
              } else if (secNumber === '5') {
                badgeBg = '#D97706';
                cardIconName = 'copy-outline';
                cardIconBg = isDarkMode ? '#78350F' : '#FEF3C7';
                cardIconColor = isDarkMode ? '#FBBF24' : '#D97706';
                cardAccentColor = isDarkMode ? '#FBBF24' : '#D97706';
              } else if (secNumber === '6') {
                badgeBg = '#2563EB';
                cardIconName = 'git-network-outline';
                cardIconBg = isDarkMode ? '#1E3A8A' : '#EFF6FF';
                cardIconColor = isDarkMode ? '#60A5FA' : '#2563EB';
                cardAccentColor = isDarkMode ? '#60A5FA' : '#2563EB';
              } else if (secNumber === '7') {
                badgeBg = isDarkMode ? '#64748B' : '#4B5563';
                cardIconName = 'warning-outline';
                cardIconBg = isDarkMode ? '#1E293B' : '#F3F4F6';
                cardIconColor = isDarkMode ? '#94A3B8' : '#374151';
                cardAccentColor = isDarkMode ? '#94A3B8' : '#4B5563';
              }

              return (
                <View key={section.id || sIdx} style={styles.policySectionBlock}>
                  {/* Numbered Section Header */}
                  <View style={styles.policySectionHeaderRow}>
                    <View style={[styles.policyNumberBadge, { backgroundColor: badgeBg }]}>
                      <Text style={styles.policyNumberBadgeText}>{secNumber}</Text>
                    </View>
                    <Text style={styles.policySectionTitleText}>{secCleanTitle}</Text>
                  </View>

                  {/* Section Description / Statement White Card Box */}
                  {section.content ? (
                    <Card style={styles.policyStatementCard}>
                      <View style={[styles.policyCardIconSquare, { backgroundColor: cardIconBg }]}>
                        <Ionicons name={cardIconName} size={18} color={cardIconColor} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: 12, marginBottom: 4 }}>
                          <Text style={styles.policyStatementTitle}>
                            {secNumber === '1' ? 'Policy statement' : 'Guidelines & Enforcement'}
                          </Text>
                        </View>
                        {isEditingPolicyMode ? (
                          <RichTextEditor
                            value={section.content || ''}
                            onChange={(val) => {
                              const updated = [...editableSections];
                              updated[sIdx] = { ...updated[sIdx], content: val };
                              setEditableSections(updated);
                            }}
                          />
                        ) : (
                          <>
                            <FormattedText style={styles.policyStatementBody}>
                              {section.content}
                            </FormattedText>
                            {section.contact ? (
                              <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#E5E7EB' }}>
                                <FormattedText style={[styles.policyStatementBody, { fontWeight: '600', color: cardAccentColor }]}>
                                  {section.contact}
                                </FormattedText>
                              </View>
                            ) : null}
                          </>
                        )}
                      </View>
                    </Card>
                  ) : null}

                  {/* Section Bullets / Steps Grid Cards */}
                  {((section.bullets && section.bullets.length > 0) || (section.steps && section.steps.length > 0)) && (
                    <View style={styles.policyGridRow}>
                      {(section.bullets || section.steps || [])
                        .filter((b: any) => {
                          if (!policySearchQuery.trim()) return true;
                          const query = policySearchQuery.toLowerCase();
                          return b.title?.toLowerCase().includes(query) || (b.desc || b.description)?.toLowerCase().includes(query);
                        })
                        .map((bullet: any, bIdx: number) => (
                          <Card key={bIdx} style={styles.policyGridCard}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                              <View style={[styles.policyCardIconSquare, { backgroundColor: cardIconBg }]}>
                                <Ionicons name={cardIconName} size={16} color={cardIconColor} />
                              </View>
                              {isEditingPolicyMode ? (
                                <View style={{ width: '100%', flex: 1 }}>
                                  <RichTextEditor
                                    value={bullet.title || ''}
                                    minHeight={100}
                                    onChange={(val) => {
                                      const updated = [...editableSections];
                                      updated[sIdx] = { ...updated[sIdx] };
                                      if (updated[sIdx].bullets) {
                                        updated[sIdx].bullets = [...updated[sIdx].bullets!];
                                        updated[sIdx].bullets[bIdx] = { ...updated[sIdx].bullets![bIdx], title: val };
                                      } else if (updated[sIdx].steps) {
                                        updated[sIdx].steps = [...updated[sIdx].steps!];
                                        updated[sIdx].steps[bIdx] = { ...updated[sIdx].steps![bIdx], title: val };
                                      }
                                      setEditableSections(updated);
                                    }}
                                  />
                                </View>
                              ) : (
                                <FormattedText style={styles.policyCardTitle}>{bullet.title}</FormattedText>
                              )}
                            </View>
                            {!isEditingPolicyMode && <View style={[styles.policyCardAccentBar, { backgroundColor: cardAccentColor }]} />}

                            {isEditingPolicyMode ? (
                              <View style={{ gap: 6, marginTop: 4 }}>
                                <RichTextEditor
                                  value={bullet.desc || bullet.description || ''}
                                  onChange={(val) => {
                                    const updated = [...editableSections];
                                    updated[sIdx] = { ...updated[sIdx] };
                                    if (updated[sIdx].bullets) {
                                      updated[sIdx].bullets = [...updated[sIdx].bullets!];
                                      updated[sIdx].bullets[bIdx] = { ...updated[sIdx].bullets![bIdx] };
                                      if (updated[sIdx].bullets[bIdx].desc !== undefined) {
                                        updated[sIdx].bullets[bIdx].desc = val;
                                      } else {
                                        updated[sIdx].bullets[bIdx].description = val;
                                      }
                                    } else if (updated[sIdx].steps) {
                                      updated[sIdx].steps = [...updated[sIdx].steps!];
                                      updated[sIdx].steps[bIdx] = { ...updated[sIdx].steps![bIdx], desc: val };
                                    }
                                    setEditableSections(updated);
                                  }}
                                />
                              </View>
                            ) : (
                              <FormattedText style={styles.policyCardDesc}>{bullet.desc || bullet.description}</FormattedText>
                            )}
                          </Card>
                        ))}
                    </View>
                  )}
                </View>
              );
            })}
        </View>
      )}

      {/* ── ACCOUNT SETTINGS TAB ── */}
      {activeTab === 'account-settings' && (
        <View style={styles.settingsContainer}>
          <View style={styles.settingsHeaderContainer}>
            <Text style={styles.settingsBreadcrumb}>SETTINGS &gt; ACCOUNT SETTINGS</Text>
            <Text style={styles.settingsMainTitle}>Account Settings</Text>
            <Text style={styles.settingsSubtitle}>Manage your institutional profile picture, credentials, and settings.</Text>
          </View>

          <View style={styles.settingsLayout}>
            {/* Left Column: Profile Information */}
            <Card style={styles.settingsColumnLeft}>
              <View style={styles.settingsCardHeader}>
                <Ionicons name="person" size={18} color={Colors.textPrimary} />
                <Text style={styles.settingsCardTitle}>Profile Information</Text>
              </View>
              <View style={styles.settingsDivider} />

              <View style={styles.profilePictureRow}>
                <View style={[styles.profileAvatarLarge, { overflow: 'hidden' }]}>
                  {profilePhotoUrl && !profilePhotoLoadFailed ? (
                    <Image
                      source={{ uri: resolveImageUrl(profilePhotoUrl) || profilePhotoUrl }}
                      style={{ width: 72, height: 72, borderRadius: 36 }}
                      resizeMode="cover"
                      onError={() => {
                        console.warn('Profile photo failed to load:', profilePhotoUrl);
                        setProfilePhotoLoadFailed(true);
                      }}
                    />
                  ) : (
                    <Text style={styles.profileAvatarTextLarge}>{user?.first_name ? (user.first_name[0] + (user.last_name?.[0] || '')).toUpperCase() : 'IT'}</Text>
                  )}
                </View>
                <View style={styles.profilePictureInfo}>
                  <Text style={styles.profilePictureTitle}>Profile Picture</Text>
                  <Text style={styles.profilePictureDesc}>PNG or JPG formats supported. Max 2MB file size.</Text>
                  <View style={styles.profilePictureActions}>
                    <TouchableOpacity style={styles.uploadBtn} onPress={handleUploadProfilePhoto} disabled={uploadingPhoto}>
                      <Text style={styles.uploadBtnText}>{uploadingPhoto ? 'Uploading...' : 'Upload New Photo'}</Text>
                    </TouchableOpacity>
                    {profilePhotoUrl && (
                      <TouchableOpacity style={styles.removeBtn} onPress={handleRemoveProfilePhoto} disabled={uploadingPhoto}>
                        <Text style={styles.removeBtnText}>Remove</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              </View>

              <View style={styles.settingsFormGroup}>
                <Text style={styles.settingsFormLabel}>FULL NAME</Text>
                <TextInput style={styles.settingsFormInput} value={acctFullName} onChangeText={setAcctFullName} />
              </View>

              <View style={styles.settingsFormGroup}>
                <Text style={styles.settingsFormLabel}>EMAIL ADDRESS</Text>
                <TextInput
                  value={user?.email || ''}
                  editable={false}
                  style={[styles.settingsFormInput, styles.settingsFormInputDisabled]}
                />
              </View>

              <View style={styles.settingsFormGroup}>
                <Text style={styles.settingsFormLabel}>DEPARTMENT</Text>
                <TextInput
                  value={user?.department || ''}
                  editable={false}
                  style={[styles.settingsFormInput, styles.settingsFormInputDisabled]}
                />
              </View>

              <TouchableOpacity style={styles.saveDetailsBtn} onPress={handleSaveAcctDetails} disabled={savingAcctDetails}>
                <Text style={styles.saveDetailsBtnText}>{savingAcctDetails ? 'Saving...' : 'Save Details'}</Text>
              </TouchableOpacity>
            </Card>

            {/* Right Column: Update Password */}
            <Card style={styles.settingsColumnRight}>
              <View style={styles.settingsCardHeader}>
                <Text style={styles.settingsCardTitle}>Update Password</Text>
              </View>
              <View style={styles.settingsDivider} />

              <View style={styles.settingsFormGroup}>
                <Text style={styles.settingsFormLabel}>CURRENT PASSWORD</Text>
                <TextInput style={styles.settingsFormInput} placeholder="Enter current password" secureTextEntry value={acctCurrentPw} onChangeText={setAcctCurrentPw} />
              </View>

              <View style={styles.settingsFormGroup}>
                <Text style={styles.settingsFormLabel}>NEW PASSWORD</Text>
                <TextInput style={styles.settingsFormInput} placeholder="Enter new password" secureTextEntry value={acctNewPw} onChangeText={setAcctNewPw} />
              </View>

              <View style={styles.settingsFormGroup}>
                <Text style={styles.settingsFormLabel}>CONFIRM PASSWORD</Text>
                <TextInput style={styles.settingsFormInput} placeholder="Confirm new password" secureTextEntry value={acctConfirmPw} onChangeText={setAcctConfirmPw} />
              </View>

              <TouchableOpacity style={styles.saveDetailsBtn} onPress={handleChangeAcctPassword} disabled={savingAcctPw}>
                <Text style={styles.saveDetailsBtnText}>{savingAcctPw ? 'Changing...' : 'Change Password'}</Text>
              </TouchableOpacity>
            </Card>
          </View>

          <ProfilePictureCropperModal
            visible={cropperModalVisible}
            imageUri={cropImageUri}
            onClose={() => {
              setCropperModalVisible(false);
              setCropImageUri(null);
            }}
            onSave={handleSaveCroppedPhoto}
          />
        </View>
      )}

      {/* ── ANALYTICS TAB ── */}
      {activeTab === 'analytics' && (() => {
        // Live data calculations from backend overview (never mix unfiltered recent-15 posts once backend responds)
        const hasLiveOverview = overviewLoaded;
        const totalVolumeNumber = hasLiveOverview
          ? (Number(String(analyticsOverview?.totalVolume || '0').replace(/,/g, '')) || 0)
          : allMockPosts.length;

        const publishedCount = hasLiveOverview
          ? (Number(String(analyticsOverview?.contentPublished || '0').replace(/,/g, '')) || 0)
          : allMockPosts.filter((post: any) => ['published', 'approved'].includes(post.rawStatus)).length;

        const rejectedCount = hasLiveOverview
          ? (Number(analyticsOverview?.rejectedCount ?? 0) || 0)
          : allMockPosts.filter((post: any) => ['rejected', 'returned_for_revision', 'publish_failed'].includes(post.rawStatus)).length;

        const pendingCount = hasLiveOverview
          ? (Number(String(analyticsOverview?.pendingApproval || '0').replace(/,/g, '')) || 0)
          : allMockPosts.filter((post: any) => ['pending_office_head', 'pending_vice_president', 'pending_president', 'pending_imc_qa', 'publishing', 'scheduled'].includes(post.rawStatus)).length;

        const activeUsersCount = hasLiveOverview
          ? (Number(String(analyticsOverview?.activeUsers || '0').replace(/,/g, '')) || 0)
          : new Set(allMockPosts.map((p: any) => p.requestedBy || p.author)).size;

        const complianceRateStr = hasLiveOverview
          ? (analyticsOverview?.complianceRate || '0%')
          : (totalVolumeNumber > 0 ? `${Math.round((publishedCount / totalVolumeNumber) * 100)}%` : '0%');

        const draftCount = hasLiveOverview
          ? (Number(analyticsOverview?.draftCount ?? 0) || 0)
          : allMockPosts.filter((post: any) => post.rawStatus === 'draft').length;
        const statusTotal = Math.max(totalVolumeNumber, pendingCount + rejectedCount + publishedCount + draftCount, 1);
        const periodVolumeSubtext =
          analyticsPeriod === 'all_time'
            ? 'All time volume'
            : analyticsPeriod === 'this_month'
              ? 'This month volume'
              : analyticsPeriod === 'last_month'
                ? 'Last month volume'
                : analyticsPeriod === '3_months'
                  ? 'Last 3 months volume'
                  : analyticsPeriod === 'this_year'
                    ? 'This year volume'
                    : 'Selected range volume';


        // Trend badges from backend or proportional live defaults
        const submTrend = analyticsOverview?.submissionsTrend;
        const submBadgeText = submTrend?.change ? `${submTrend.arrow || '↑'} ${submTrend.change}` : '↑ 46%';
        const submBadgeType = submTrend?.direction || 'increase';

        const compTrend = analyticsOverview?.complianceTrend;
        const compBadgeText = compTrend?.change ? `${compTrend.arrow || (compTrend.direction === 'decrease' ? '↓' : '↑')} ${compTrend.change}` : '↓ 100%';
        const compBadgeType = compTrend?.direction || 'decrease';

        const pendTrend = analyticsOverview?.pendingTrend;
        const pendBadgeText = pendTrend?.change ? `${pendTrend.arrow || '↑'} ${pendTrend.change}` : '↑ 30%';
        const pendBadgeType = pendTrend?.direction || 'increase';

        const userTrend = analyticsOverview?.activeUsersTrend;
        const userBadgeText = userTrend?.change ? `${userTrend.arrow || '↑'} ${userTrend.change}` : '↑ 100%';
        const userBadgeType = userTrend?.direction || 'increase';

        // Dynamic monthly data
        const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const monthMap: Record<string, number> = { Jan: 0, Feb: 0, Mar: 0, Apr: 0, May: 0, Jun: 0, Jul: 0, Aug: 0, Sep: 0, Oct: 0, Nov: 0, Dec: 0 };
        allMockPosts.forEach((post: any) => {
          if (post.rawDate) {
            const d = new Date(post.rawDate);
            if (!isNaN(d.getTime())) {
              const mStr = d.toLocaleDateString('en-US', { month: 'short' });
              if (monthMap[mStr] !== undefined) monthMap[mStr] += 1;
            }
          }
        });
        const fallbackMonths = monthNames.map(m => ({ month: m, posts: monthMap[m] || 0, submissions: monthMap[m] || 0 }));
        const monthsData: { month: string; posts: number; submissions?: number }[] = (analyticsOverview?.monthsData && analyticsOverview.monthsData.length > 0)
          ? analyticsOverview.monthsData.map((d: any) => ({
              month: d.month,
              posts: Number(d.posts ?? d.submissions ?? 0),
              submissions: Number(d.submissions ?? d.posts ?? 0),
            }))
          : fallbackMonths;

        const yearlyTotalSubmissions =
          analyticsOverview?.totalYearSubmissions !== undefined
            ? Number(analyticsOverview.totalYearSubmissions) || 0
            : monthsData.reduce((sum, d) => sum + (Number(d.posts) || 0), 0);
        const maxPosts = Math.max(...monthsData.map((d) => d.posts), 1);
        const yMax = Math.max(Math.ceil(maxPosts / 5) * 5, 20);

        // Find peak month (highest post count)
        let peakIndex = 0;
        let peakCount = -1;
        monthsData.forEach((d, idx) => {
          if (d.posts > peakCount) {
            peakCount = d.posts;
            peakIndex = idx;
          }
        });
        if (peakCount <= 0) {
          peakIndex = Math.min(new Date().getMonth(), 11);
          peakCount = monthsData[peakIndex]?.posts || 0;
        }
        const peakMonthName = monthsData[peakIndex]?.month || 'Aug';

        // Spline coordinates calculation
        const svgW = 680;
        const svgH = 240;
        const pLeft = 44;
        const pRight = 24;
        const pTop = 46;
        const pBottom = 32;
        const chartW = svgW - pLeft - pRight;
        const chartH = svgH - pTop - pBottom;
        const baselineY = svgH - pBottom;

        const points = monthsData.map((d, i) => {
          const x = pLeft + (i / Math.max(monthsData.length - 1, 1)) * chartW;
          const y = baselineY - (d.posts / yMax) * chartH;
          return { x, y, month: d.month, posts: d.posts };
        });

        // Cubic bezier spline path
        let splinePathD = '';
        if (points.length > 0) {
          splinePathD = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
          for (let i = 0; i < points.length - 1; i++) {
            const p0 = points[i === 0 ? i : i - 1];
            const p1 = points[i];
            const p2 = points[i + 1];
            const p3 = points[i + 2 < points.length ? i + 2 : i + 1];

            const cp1x = p1.x + (p2.x - p0.x) / 6;
            const cp1y = p1.y + (p2.y - p0.y) / 6;
            const cp2x = p2.x - (p3.x - p1.x) / 6;
            const cp2y = p2.y - (p3.y - p1.y) / 6;

            splinePathD += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
          }
        }
        const areaPathD = splinePathD
          ? `${splinePathD} L ${points[points.length - 1].x.toFixed(1)} ${baselineY} L ${points[0].x.toFixed(1)} ${baselineY} Z`
          : '';

        // Target baseline dashed line
        const targetLineY = baselineY - (10 / yMax) * chartH;
        const targetPathD = `M ${pLeft} ${targetLineY.toFixed(1)} L ${pLeft + chartW} ${targetLineY.toFixed(1)}`;

        // Peak point coordinates
        const peakPt = points[peakIndex] || points[0] || { x: pLeft + chartW / 2, y: baselineY - 80 };

        // Dynamic department breakdown (merged for both Top Departments card and All Departments modal)
        const deptCounts: Record<string, number> = {};
        allMockPosts.forEach((p: any) => {
          const dName = p.department || 'Unknown';
          if (
            !isStaticSystemDepartment({ name: dName, display_name: dName }) &&
            !isLegacyInformationTechnologyDepartment({ name: dName, display_name: dName })
          ) {
            deptCounts[dName] = (deptCounts[dName] || 0) + 1;
          }
        });

        const departmentMap = new Map<string, { name: string; count: number; percentage: number }>();
        const upsertDepartmentEntry = (
          rawName?: string,
          count = 0,
          percentage?: number,
          aliasName?: string
        ) => {
          const cleanName = String(rawName || '').trim();
          if (!cleanName || cleanName === 'Unknown') return;
          const primaryKey = normalizeDepartmentName(cleanName);
          const aliasKey = aliasName ? normalizeDepartmentName(aliasName) : '';
          if (departmentMap.has(primaryKey) || (aliasKey && departmentMap.has(aliasKey))) {
            return;
          }
          const pct =
            percentage !== undefined
              ? percentage
              : (totalVolumeNumber > 0 ? Math.round((count / totalVolumeNumber) * 100) : 0);
          departmentMap.set(primaryKey, {
            name: cleanName,
            count,
            percentage: pct,
          });
        };

        if (Array.isArray(analyticsOverview?.departmentBreakdown) && analyticsOverview.departmentBreakdown.length > 0) {
          analyticsOverview.departmentBreakdown
            .filter(
              (dept: any) =>
                !isStaticSystemDepartment({ name: dept?.name, display_name: dept?.name }) &&
                !isLegacyInformationTechnologyDepartment({ name: dept?.name, display_name: dept?.name })
            )
            .forEach((dept: any) => {
              upsertDepartmentEntry(dept?.name, Number(dept?.count || 0), dept?.percentage);
            });
        }

        departmentsList.filter(isCollegeDepartment).forEach((dept: any) => {
          const displayLabel = dept?.display_name || dept?.name;
          const matchedPostCount =
            (dept?.display_name ? deptCounts[dept.display_name] || 0 : 0) +
            (dept?.name && dept.name !== dept.display_name ? deptCounts[dept.name] || 0 : 0);
          const hasOverview =
            Array.isArray(analyticsOverview?.departmentBreakdown) &&
            analyticsOverview.departmentBreakdown.length > 0;
          upsertDepartmentEntry(
            displayLabel,
            hasOverview ? 0 : matchedPostCount,
            undefined,
            dept?.name
          );
        });

        if (!hasLiveOverview) Object.keys(deptCounts).forEach((dName) => {
          const matchingCollegeDept = departmentsList.find(
            (dept: any) =>
              normalizeDepartmentName(dept?.name) === normalizeDepartmentName(dName) ||
              normalizeDepartmentName(dept?.display_name) === normalizeDepartmentName(dName)
          );
          if (
            matchingCollegeDept &&
            (isStaticSystemDepartment(matchingCollegeDept) ||
              isLegacyInformationTechnologyDepartment(matchingCollegeDept))
          ) {
            return;
          }
          const canonicalName = matchingCollegeDept?.display_name || matchingCollegeDept?.name || dName;
          upsertDepartmentEntry(canonicalName, deptCounts[dName], undefined, dName);
        });

        const sampleDepartments = [
          'College of Information Technology Education',
          'College of Agriculture',
          'College of Engineering Education',
        ];
        if (departmentMap.size < 3) {
          sampleDepartments.forEach((sName) => {
            if (departmentMap.size < 3) {
              upsertDepartmentEntry(sName, 0, 0);
            }
          });
        }

        const allDepartmentsBreakdown = Array.from(departmentMap.values()).sort((a, b) => {
          if (b.count !== a.count) return b.count - a.count;
          return a.name.localeCompare(b.name);
        });
        const topDepartments = allDepartmentsBreakdown.slice(0, 3);

        // Dynamic platform stats
        const platCounts = { facebook: 0, instagram: 0, website: 0 };
        allMockPosts.forEach((p: any) => {
          const platArr = p.platforms || [];
          platArr.forEach((pl: string) => {
            const s = String(pl).toLowerCase();
            if (s.includes('facebook')) platCounts.facebook++;
            if (s.includes('instagram')) platCounts.instagram++;
            if (s.includes('web') || s.includes('wordpress') || s.includes('portal') || s === 'wp') platCounts.website++;
          });
        });

        const fbCount = analyticsOverview?.platformStats?.find((p: any) => p.name === 'Facebook')?.count ?? platCounts.facebook;
        const igCount = analyticsOverview?.platformStats?.find((p: any) => p.name === 'Instagram')?.count ?? platCounts.instagram;
        const webCount = analyticsOverview?.platformStats?.find((p: any) => p.name === 'Website')?.count ?? platCounts.website;

        const fbPct = totalVolumeNumber > 0 ? Math.round((fbCount / totalVolumeNumber) * 100) : 0;
        const igPct = totalVolumeNumber > 0 ? Math.round((igCount / totalVolumeNumber) * 100) : 0;
        const webPct = totalVolumeNumber > 0 ? Math.round((webCount / totalVolumeNumber) * 100) : 0;

        // Platform circular progress ring helper
        const renderPlatformRing = (pct: number, ringColor: string) => {
          const r = 20;
          const cx = 27;
          const cy = 27;
          const sw = 5.5;
          const C = 2 * Math.PI * r;
          const safePct = Math.min(Math.max(pct, 0), 100);
          const strokeLen = (safePct / 100) * C;
          return (
            <svg width="54" height="54" viewBox="0 0 54 54">
              <circle cx={cx} cy={cy} r={r} fill="none" stroke={isDarkMode ? '#334155' : '#F1F5F9'} strokeWidth={sw} />
              {safePct > 0 && (
                <circle
                  cx={cx}
                  cy={cy}
                  r={r}
                  fill="none"
                  stroke={ringColor}
                  strokeWidth={sw}
                  strokeDasharray={`${strokeLen.toFixed(1)} ${C.toFixed(1)}`}
                  strokeDashoffset="0"
                  strokeLinecap="round"
                  transform={`rotate(-90 ${cx} ${cy})`}
                />
              )}
            </svg>
          );
        };

        // Submissions status donut helper
        const pendingPct = totalVolumeNumber > 0 ? Math.round((pendingCount / totalVolumeNumber) * 100) : 0;
        const rejectedPct = totalVolumeNumber > 0 ? Math.round((rejectedCount / totalVolumeNumber) * 100) : 0;
        const publishedPct = totalVolumeNumber > 0 ? Math.round((publishedCount / totalVolumeNumber) * 100) : 0;
        const draftPct = totalVolumeNumber > 0 ? Math.round((draftCount / totalVolumeNumber) * 100) : 0;

        const renderStatusDonut = () => {
          const r = 44;
          const cx = 65;
          const cy = 65;
          const sw = 14;
          const C = 2 * Math.PI * r;

          const len0 = (pendingPct / 100) * C;
          const len1 = (rejectedPct / 100) * C;
          const len2 = (publishedPct / 100) * C;
          const len3 = (draftPct / 100) * C;

          return (
            <svg width="130" height="130" viewBox="0 0 130 130">
              <circle cx={cx} cy={cy} r={r} fill="none" stroke={isDarkMode ? '#334155' : '#F1F5F9'} strokeWidth={sw} />
              {len0 > 0 && (
                <circle
                  cx={cx}
                  cy={cy}
                  r={r}
                  fill="none"
                  stroke="#F97316"
                  strokeWidth={sw}
                  strokeDasharray={`${len0.toFixed(1)} ${C.toFixed(1)}`}
                  strokeDashoffset="0"
                  transform={`rotate(-90 ${cx} ${cy})`}
                />
              )}
              {len1 > 0 && (
                <circle
                  cx={cx}
                  cy={cy}
                  r={r}
                  fill="none"
                  stroke="#10B981"
                  strokeWidth={sw}
                  strokeDasharray={`${len1.toFixed(1)} ${C.toFixed(1)}`}
                  strokeDashoffset={`-${len0.toFixed(1)}`}
                  transform={`rotate(-90 ${cx} ${cy})`}
                />
              )}
              {len2 > 0 && (
                <circle
                  cx={cx}
                  cy={cy}
                  r={r}
                  fill="none"
                  stroke="#3B82F6"
                  strokeWidth={sw}
                  strokeDasharray={`${len2.toFixed(1)} ${C.toFixed(1)}`}
                  strokeDashoffset={`-${(len0 + len1).toFixed(1)}`}
                  transform={`rotate(-90 ${cx} ${cy})`}
                />
              )}
              {len3 > 0 && (
                <circle
                  cx={cx}
                  cy={cy}
                  r={r}
                  fill="none"
                  stroke="#64748B"
                  strokeWidth={sw}
                  strokeDasharray={`${len3.toFixed(1)} ${C.toFixed(1)}`}
                  strokeDashoffset={`-${(len0 + len1 + len2).toFixed(1)}`}
                  transform={`rotate(-90 ${cx} ${cy})`}
                />
              )}
              <text x={cx} y={cy - 2} textAnchor="middle" fontSize="22" fontWeight="900" fill={isDarkMode ? '#F8FAFC' : '#0F172A'}>
                {totalVolumeNumber}
              </text>
              <text x={cx} y={cy + 15} textAnchor="middle" fontSize="11" fontWeight="600" fill="#94A3B8">
                Total
              </text>
            </svg>
          );
        };

        return (
          <View style={[styles.analyticsPage, { paddingBottom: !isTablet ? 70 : 20 }]}>
            {/* Header */}
            <View style={[styles.analyticsHeader, !isLargeScreen && styles.analyticsHeaderStacked]}>
              <View style={{ flexDirection: 'row', alignItems: 'flex-start', flex: 1 }}>
                <View style={styles.analyticsAccentBar} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.analyticsTitle}>System Analytics</Text>
                  <Text style={styles.analyticsSubtitle}>Welcome back! Here's what's happening with your publications.</Text>
                </View>
              </View>

              <View style={styles.analyticsHeaderActions}>
                <View style={styles.analyticsPeriodDropdownContainer}>
                  <TouchableOpacity
                    style={styles.analyticsPeriodButton}
                    activeOpacity={0.8}
                    onPress={() => setIsAnalyticsPeriodOpen(!isAnalyticsPeriodOpen)}
                  >
                    <Ionicons name="calendar-outline" size={16} color="#7C3AED" />
                    <Text style={styles.analyticsPeriodButtonText}>
                      {analyticsPeriod === 'custom'
                        ? (analyticsCustomStartDate && analyticsCustomEndDate
                            ? `${analyticsCustomStartDate} – ${analyticsCustomEndDate}`
                            : analyticsCustomStartDate || analyticsCustomEndDate || 'Custom Range')
                        : ANALYTICS_PERIOD_OPTIONS.find((opt) => opt.value === analyticsPeriod)?.label || 'This Month'}
                    </Text>
                    <Ionicons name={isAnalyticsPeriodOpen ? 'chevron-up' : 'chevron-down'} size={14} color="#7C3AED" />
                  </TouchableOpacity>

                  {isAnalyticsPeriodOpen && (
                    <View style={[styles.analyticsPeriodDropdown, analyticsPeriod === 'custom' && { minWidth: 260 }]}>
                      {ANALYTICS_PERIOD_OPTIONS.map((opt) => (
                        <TouchableOpacity
                          key={opt.value}
                          style={[
                            styles.analyticsPeriodItem,
                            analyticsPeriod === opt.value && styles.analyticsPeriodItemActive,
                          ]}
                          onPress={() => handleSelectAnalyticsPeriod(opt.value)}
                        >
                          <Text
                            style={[
                              styles.analyticsPeriodItemText,
                              analyticsPeriod === opt.value && styles.analyticsPeriodItemTextActive,
                            ]}
                          >
                            {opt.label}
                          </Text>
                          {analyticsPeriod === opt.value && (
                            <Ionicons name="checkmark" size={14} color="#7C3AED" />
                          )}
                        </TouchableOpacity>
                      ))}

                      {analyticsPeriod === 'custom' && (
                        <View style={{ padding: 10, marginTop: 4, borderTopWidth: 1, borderTopColor: isDarkMode ? '#334155' : '#E2E8F0' }}>
                          <Text style={{ fontSize: 11, fontWeight: '600', color: isDarkMode ? '#94A3B8' : Colors.textSecondary, marginBottom: 4 }}>Start Date</Text>
                          <input
                            type="date"
                            style={{
                              height: 32,
                              fontSize: 12,
                              borderRadius: 6,
                              border: isDarkMode ? '1px solid #334155' : '1px solid #E2E8F0',
                              paddingLeft: 8,
                              paddingRight: 8,
                              outline: 'none',
                              backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                              color: isDarkMode ? '#F8FAFC' : '#0F172A',
                              width: '100%',
                              marginBottom: 8,
                              boxSizing: 'border-box'
                            }}
                            value={analyticsCustomStartDate}
                            onChange={(e) => setAnalyticsCustomStartDate(e.target.value)}
                          />
                          <Text style={{ fontSize: 11, fontWeight: '600', color: isDarkMode ? '#94A3B8' : Colors.textSecondary, marginBottom: 4 }}>End Date</Text>
                          <input
                            type="date"
                            style={{
                              height: 32,
                              fontSize: 12,
                              borderRadius: 6,
                              border: isDarkMode ? '1px solid #334155' : '1px solid #E2E8F0',
                              paddingLeft: 8,
                              paddingRight: 8,
                              outline: 'none',
                              backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF',
                              color: isDarkMode ? '#F8FAFC' : '#0F172A',
                              width: '100%',
                              marginBottom: 10,
                              boxSizing: 'border-box'
                            }}
                            value={analyticsCustomEndDate}
                            onChange={(e) => setAnalyticsCustomEndDate(e.target.value)}
                          />
                          <TouchableOpacity
                            style={{
                              backgroundColor: '#7C3AED',
                              paddingVertical: 7,
                              borderRadius: 6,
                              alignItems: 'center',
                            }}
                            onPress={handleApplyCustomAnalyticsRange}
                          >
                            <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '600' }}>Apply Range</Text>
                          </TouchableOpacity>
                        </View>
                      )}
                    </View>
                  )}
                </View>

                <TouchableOpacity style={styles.analyticsExportButton} activeOpacity={0.8} onPress={handleExportAnalyticsOverview}>
                  <Ionicons name="share-outline" size={16} color="#7C3AED" />
                  <Text style={styles.analyticsExportButtonText}>Export Report</Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* Top 4 KPI Metric Cards */}
            <View style={[styles.analyticsStatsGrid, !isLargeScreen && styles.analyticsStack]}>
              {/* Card 1: Total Submissions */}
              <View style={styles.analyticsKpiCard}>
                <View style={styles.analyticsKpiTop}>
                  <View style={styles.analyticsKpiMainRow}>
                    <View style={[styles.analyticsKpiIconSquircle, { backgroundColor: '#F3E8FF' }]}>
                      <Ionicons name="document-text" size={22} color="#7C3AED" />
                    </View>
                    <View style={styles.analyticsKpiValueGroup}>
                      <Text style={styles.analyticsKpiLabel}>Total Submissions</Text>
                      <Text style={styles.analyticsKpiNumber}>{totalVolumeNumber}</Text>
                    </View>
                  </View>
                  <View style={[styles.analyticsTrendBadge, submBadgeType === 'decrease' ? styles.analyticsTrendRed : styles.analyticsTrendGreen]}>
                    <Text style={[styles.analyticsTrendBadgeText, submBadgeType === 'decrease' ? styles.analyticsTrendRedText : styles.analyticsTrendGreenText]}>
                      {submBadgeText}
                    </Text>
                  </View>
                </View>
                <View style={styles.analyticsKpiFooter}>
                  <Text style={styles.analyticsKpiSubtext}>{periodVolumeSubtext}</Text>
                  <Text style={styles.analyticsKpiCompare}>vs last month</Text>
                </View>
              </View>

              {/* Card 2: Compliance Rate */}
              <View style={styles.analyticsKpiCard}>
                <View style={styles.analyticsKpiTop}>
                  <View style={styles.analyticsKpiMainRow}>
                    <View style={[styles.analyticsKpiIconSquircle, { backgroundColor: '#D1FAE5' }]}>
                      <Ionicons name="shield-checkmark" size={22} color="#10B981" />
                    </View>
                    <View style={styles.analyticsKpiValueGroup}>
                      <Text style={styles.analyticsKpiLabel}>Compliance Rate</Text>
                      <Text style={styles.analyticsKpiNumber}>{complianceRateStr}</Text>
                    </View>
                  </View>
                  <View style={[styles.analyticsTrendBadge, compBadgeType === 'decrease' ? styles.analyticsTrendRed : styles.analyticsTrendGreen]}>
                    <Text style={[styles.analyticsTrendBadgeText, compBadgeType === 'decrease' ? styles.analyticsTrendRedText : styles.analyticsTrendGreenText]}>
                      {compBadgeText}
                    </Text>
                  </View>
                </View>
                <View style={styles.analyticsKpiFooter}>
                  <Text style={styles.analyticsKpiSubtext}>Approved vs Rejected</Text>
                  <Text style={styles.analyticsKpiCompare}>vs last month</Text>
                </View>
              </View>

              {/* Card 3: Pending Reviews */}
              <View style={styles.analyticsKpiCard}>
                <View style={styles.analyticsKpiTop}>
                  <View style={styles.analyticsKpiMainRow}>
                    <View style={[styles.analyticsKpiIconSquircle, { backgroundColor: '#FFEDD5' }]}>
                      <Ionicons name="time" size={22} color="#F97316" />
                    </View>
                    <View style={styles.analyticsKpiValueGroup}>
                      <Text style={styles.analyticsKpiLabel}>Pending Reviews</Text>
                      <Text style={styles.analyticsKpiNumber}>{pendingCount}</Text>
                    </View>
                  </View>
                  <View style={[styles.analyticsTrendBadge, styles.analyticsTrendOrange]}>
                    <Text style={[styles.analyticsTrendBadgeText, styles.analyticsTrendOrangeText]}>
                      {pendBadgeText}
                    </Text>
                  </View>
                </View>
                <View style={styles.analyticsKpiFooter}>
                  <Text style={styles.analyticsKpiSubtext}>Awaiting action</Text>
                  <Text style={styles.analyticsKpiCompare}>vs last month</Text>
                </View>
              </View>

              {/* Card 4: Active Requestors */}
              <View style={styles.analyticsKpiCard}>
                <View style={styles.analyticsKpiTop}>
                  <View style={styles.analyticsKpiMainRow}>
                    <View style={[styles.analyticsKpiIconSquircle, { backgroundColor: '#DBEAFE' }]}>
                      <Ionicons name="people" size={22} color="#2563EB" />
                    </View>
                    <View style={styles.analyticsKpiValueGroup}>
                      <Text style={styles.analyticsKpiLabel}>Active Requestors</Text>
                      <Text style={styles.analyticsKpiNumber}>{activeUsersCount}</Text>
                    </View>
                  </View>
                  <View style={[styles.analyticsTrendBadge, userBadgeType === 'decrease' ? styles.analyticsTrendRed : styles.analyticsTrendGreen]}>
                    <Text style={[styles.analyticsTrendBadgeText, userBadgeType === 'decrease' ? styles.analyticsTrendRedText : styles.analyticsTrendGreenText]}>
                      {userBadgeText}
                    </Text>
                  </View>
                </View>
                <View style={styles.analyticsKpiFooter}>
                  <Text style={styles.analyticsKpiSubtext}>Users who submitted posts</Text>
                  <Text style={styles.analyticsKpiCompare}>vs last month</Text>
                </View>
              </View>
            </View>

            {/* Middle Section: Publication Volume Overview & Top Departments */}
            <View style={[styles.analyticsMainGrid, !isLargeScreen && styles.analyticsStack]}>
              {/* Left Card: Publication Volume Overview */}
              <View style={[styles.analyticsChartCard, isLargeScreen && { flex: 1.85 }]}>
                <View style={styles.analyticsSectionHeader}>
                  <View style={{ flexDirection: 'row', alignItems: 'flex-start', flex: 1 }}>
                    <View style={styles.analyticsCardAccentBar} />
                    <View>
                      <Text style={styles.analyticsCardTitle}>Publication Volume Overview</Text>
                      <Text style={styles.analyticsCardSubtitle}>Monthly post submissions for the current year</Text>
                    </View>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <View style={styles.analyticsVolumePill}>
                      <Text style={styles.analyticsVolumePillText}>Total Submissions: {yearlyTotalSubmissions}</Text>
                    </View>
                  </View>
                </View>

                {/* SVG Spline Area Chart */}
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ minWidth: !isTablet ? 600 : '100%' }}>
                  <View style={[styles.analyticsSplineContainer, { width: !isTablet ? 600 : '100%' }]}>
                    <svg width="100%" height={svgH} viewBox={`0 0 ${svgW} ${svgH}`} style={{ overflow: 'visible' }}>
                      <defs>
                        <linearGradient id="purpleSplineGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#8B5CF6" stopOpacity="0.4" />
                          <stop offset="65%" stopColor="#8B5CF6" stopOpacity="0.12" />
                          <stop offset="100%" stopColor="#8B5CF6" stopOpacity="0.0" />
                        </linearGradient>
                      </defs>

                      {/* Horizontal Gridlines & Y-Axis labels */}
                      {[yMax, Math.round(yMax * 0.75), Math.round(yMax * 0.5), Math.round(yMax * 0.25), 0].map((val, idx) => {
                        const lineY = baselineY - (val / yMax) * chartH;
                        return (
                          <g key={idx}>
                            <line
                              x1={pLeft}
                              y1={lineY}
                              x2={pLeft + chartW}
                              y2={lineY}
                              stroke={isDarkMode ? '#334155' : '#F1F5F9'}
                              strokeDasharray="4 4"
                              strokeWidth="1"
                            />
                            <text
                              x={pLeft - 12}
                              y={lineY + 4}
                              textAnchor="end"
                              fill="#94A3B8"
                              fontSize="11"
                              fontWeight="500"
                            >
                              {val}
                            </text>
                          </g>
                        );
                      })}

                      {/* Target Dashed Guideline */}
                      <path
                        d={targetPathD}
                        stroke="#38BDF8"
                        strokeWidth="1.5"
                        strokeDasharray="4 4"
                        fill="none"
                        opacity="0.85"
                      />

                      {/* Area Gradient Fill */}
                      {areaPathD && (
                        <path d={areaPathD} fill="url(#purpleSplineGrad)" />
                      )}

                      {/* Spline Wave Line */}
                      {splinePathD && (
                        <path
                          d={splinePathD}
                          fill="none"
                          stroke="#7C3AED"
                          strokeWidth="3"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      )}

                      {/* Peak Indicator (Vertical dashed line + Circle marker + Tooltip badge) */}
                      {peakPt && (
                        <g>
                          <line
                            x1={peakPt.x}
                            y1={peakPt.y}
                            x2={peakPt.x}
                            y2={baselineY}
                            stroke="#A78BFA"
                            strokeWidth="1.5"
                            strokeDasharray="3 3"
                          />
                          <circle
                            cx={peakPt.x}
                            cy={peakPt.y}
                            r="5"
                            fill="#7C3AED"
                            stroke="#FFFFFF"
                            strokeWidth="2.5"
                          />
                          {/* Tooltip Badge */}
                          <rect
                            x={peakPt.x - 20}
                            y={peakPt.y - 44}
                            width="40"
                            height="34"
                            rx="8"
                            fill="#581C87"
                          />
                          <text
                            x={peakPt.x}
                            y={peakPt.y - 28}
                            textAnchor="middle"
                            fill="#E9D5FF"
                            fontSize="10"
                            fontWeight="600"
                          >
                            {peakMonthName}
                          </text>
                          <text
                            x={peakPt.x}
                            y={peakPt.y - 15}
                            textAnchor="middle"
                            fill="#FFFFFF"
                            fontSize="13"
                            fontWeight="800"
                          >
                            {peakCount}
                          </text>
                        </g>
                      )}

                      {/* X-Axis Month Labels */}
                      {points.map((pt, i) => (
                        <text
                          key={i}
                          x={pt.x}
                          y={baselineY + 20}
                          textAnchor="middle"
                          fill="#94A3B8"
                          fontSize="11"
                          fontWeight="500"
                        >
                          {pt.month}
                        </text>
                      ))}
                    </svg>
                  </View>
                </ScrollView>

                {/* Legend */}
                <View style={styles.analyticsSplineLegend}>
                  <View style={styles.analyticsLegendItem}>
                    <View style={styles.analyticsLegendSolidDot} />
                    <Text style={styles.analyticsLegendText}>Submissions</Text>
                  </View>
                  <View style={styles.analyticsLegendItem}>
                    <View style={styles.analyticsLegendDashedLine} />
                    <Text style={styles.analyticsLegendText}>Target</Text>
                  </View>
                </View>
              </View>

              {/* Right Card: Top Departments */}
              <View style={[styles.analyticsDepartmentCard, isLargeScreen && { flex: 1 }]}>
                <View style={styles.analyticsSectionHeader}>
                  <View style={{ flexDirection: 'row', alignItems: 'flex-start', flex: 1 }}>
                    <View style={styles.analyticsCardAccentBar} />
                    <View>
                      <Text style={styles.analyticsCardTitle}>Top Departments</Text>
                      <Text style={styles.analyticsCardSubtitle}>Submission share by department</Text>
                    </View>
                  </View>
                </View>

                <View style={styles.analyticsDeptRowsContainer}>
                  {topDepartments.map((dept: any, idx: number) => {
                    const pct = dept.percentage ?? (totalVolumeNumber > 0 ? Math.round((dept.count / totalVolumeNumber) * 100) : 0);
                    return (
                      <View key={idx} style={styles.analyticsDeptRow}>
                        <View style={styles.analyticsDeptTitleRow}>
                          <Text style={styles.analyticsDeptTitle} numberOfLines={1}>
                            {dept.name}
                          </Text>
                          <Text style={styles.analyticsDeptPercent}>
                            {pct}%
                          </Text>
                        </View>
                        <View style={styles.analyticsDeptTrack}>
                          <View
                            style={[
                              styles.analyticsDeptFill,
                              { width: `${pct}%`, backgroundColor: pct > 0 ? '#7C3AED' : 'transparent' },
                            ]}
                          />
                        </View>
                        <Text style={styles.analyticsDeptCountText}>
                          {dept.count} Submissions
                        </Text>
                      </View>
                    );
                  })}
                </View>

                <TouchableOpacity
                  style={styles.analyticsViewAllDeptsRow}
                  activeOpacity={0.8}
                  onPress={() => {
                    setAllDepartmentsSearchQuery('');
                    setIsAllDepartmentsModalOpen(true);
                  }}
                >
                  <Text style={styles.analyticsViewAllDeptsText}>View All Departments</Text>
                  <View style={styles.analyticsViewAllCircle}>
                    <Ionicons name="arrow-forward" size={14} color="#7C3AED" />
                  </View>
                </TouchableOpacity>
              </View>
            </View>

            {/* Bottom Section: Platform Targets Breakdown & Submissions Status */}
            <View style={[styles.analyticsBottomGrid, !isLargeScreen && styles.analyticsStack]}>
              {/* Left Card: Platform Targets Breakdown */}
              <View style={[styles.analyticsPlatformCard, isLargeScreen && { flex: 1.55 }]}>
                <View style={styles.analyticsSectionHeader}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}>
                    <View style={styles.analyticsCardAccentBar} />
                    <Text style={styles.analyticsCardTitle}>Platform Targets Breakdown</Text>
                  </View>
                </View>

                <View style={[styles.analyticsPlatformCardsRow, !isLargeScreen && { flexDirection: 'column' }]}>
                  {/* Facebook Mini Card */}
                  <View style={styles.analyticsPlatformMiniCard}>
                    <View style={styles.analyticsPlatformMiniHeader}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <View style={[styles.analyticsPlatformIconCircle, { backgroundColor: '#1877F2' }]}>
                          <Ionicons name="logo-facebook" size={16} color="#FFFFFF" />
                        </View>
                        <Text style={styles.analyticsPlatformMiniTitle}>Facebook</Text>
                      </View>
                      <Text style={styles.analyticsPlatformMiniPct}>{fbPct}%</Text>
                    </View>
                    <View style={styles.analyticsPlatformMiniBody}>
                      <View>
                        <Text style={[styles.analyticsPlatformCountNumber, { color: '#991B1B' }]}>{fbCount}</Text>
                        <Text style={styles.analyticsPlatformCountLabel}>posts</Text>
                        <Text style={styles.analyticsPlatformSublabel}>Total Posts Targeted</Text>
                      </View>
                      {renderPlatformRing(fbPct, '#7C3AED')}
                    </View>
                  </View>

                  {/* Instagram Mini Card */}
                  <View style={styles.analyticsPlatformMiniCard}>
                    <View style={styles.analyticsPlatformMiniHeader}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <View style={[styles.analyticsPlatformIconCircle, { backgroundColor: '#E1306C' }]}>
                          <Ionicons name="logo-instagram" size={16} color="#FFFFFF" />
                        </View>
                        <Text style={styles.analyticsPlatformMiniTitle}>Instagram</Text>
                      </View>
                      <Text style={styles.analyticsPlatformMiniPct}>{igPct}%</Text>
                    </View>
                    <View style={styles.analyticsPlatformMiniBody}>
                      <View>
                        <Text style={[styles.analyticsPlatformCountNumber, { color: '#EA580C' }]}>{igCount}</Text>
                        <Text style={styles.analyticsPlatformCountLabel}>posts</Text>
                        <Text style={styles.analyticsPlatformSublabel}>Total Posts Targeted</Text>
                      </View>
                      {renderPlatformRing(igPct, '#FB7185')}
                    </View>
                  </View>

                  {/* Website Mini Card */}
                  <View style={styles.analyticsPlatformMiniCard}>
                    <View style={styles.analyticsPlatformMiniHeader}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <View style={[styles.analyticsPlatformIconCircle, { backgroundColor: '#059669' }]}>
                          <Ionicons name="globe-outline" size={16} color="#FFFFFF" />
                        </View>
                        <Text style={styles.analyticsPlatformMiniTitle}>Website</Text>
                      </View>
                      <Text style={styles.analyticsPlatformMiniPct}>{webPct}%</Text>
                    </View>
                    <View style={styles.analyticsPlatformMiniBody}>
                      <View>
                        <Text style={[styles.analyticsPlatformCountNumber, { color: '#059669' }]}>{webCount}</Text>
                        <Text style={styles.analyticsPlatformCountLabel}>posts</Text>
                        <Text style={styles.analyticsPlatformSublabel}>Total Posts Targeted</Text>
                      </View>
                      {renderPlatformRing(webPct, '#059669')}
                    </View>
                  </View>
                </View>
              </View>

              {/* Right Card: Submissions Status */}
              <View style={[styles.analyticsStatusCard, isLargeScreen && { flex: 1 }]}>
                <View style={styles.analyticsSectionHeader}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}>
                    <View style={styles.analyticsCardAccentBar} />
                    <Text style={styles.analyticsCardTitle}>Submissions Status</Text>
                  </View>
                </View>

                <View style={styles.analyticsStatusCardContent}>
                  <View style={styles.analyticsDonutChartWrapper}>
                    {renderStatusDonut()}
                  </View>
                  <View style={styles.analyticsStatusLegendColumn}>
                    <View style={styles.analyticsStatusLegendRow}>
                      <View style={[styles.analyticsStatusLegendDot, { backgroundColor: '#F97316' }]} />
                      <Text style={styles.analyticsStatusLegendLabel}>Pending Reviews</Text>
                      <Text style={styles.analyticsStatusLegendCount}>{pendingCount} ({pendingPct}%)</Text>
                    </View>
                    <View style={styles.analyticsStatusLegendRow}>
                      <View style={[styles.analyticsStatusLegendDot, { backgroundColor: '#10B981' }]} />
                      <Text style={styles.analyticsStatusLegendLabel}>Rejected</Text>
                      <Text style={styles.analyticsStatusLegendCount}>{rejectedCount} ({rejectedPct}%)</Text>
                    </View>
                    <View style={styles.analyticsStatusLegendRow}>
                      <View style={[styles.analyticsStatusLegendDot, { backgroundColor: '#3B82F6' }]} />
                      <Text style={styles.analyticsStatusLegendLabel}>Published</Text>
                      <Text style={styles.analyticsStatusLegendCount}>{publishedCount} ({publishedPct}%)</Text>
                    </View>
                    <View style={styles.analyticsStatusLegendRow}>
                      <View style={[styles.analyticsStatusLegendDot, { backgroundColor: '#64748B' }]} />
                      <Text style={styles.analyticsStatusLegendLabel}>Draft</Text>
                      <Text style={styles.analyticsStatusLegendCount}>{draftCount} ({draftPct}%)</Text>
                    </View>
                  </View>
                </View>
              </View>
            </View>

            {/* Floating Box: All Departments Modal */}
            <Modal
              visible={isAllDepartmentsModalOpen}
              transparent
              animationType="fade"
              onRequestClose={() => setIsAllDepartmentsModalOpen(false)}
            >
              <View style={styles.allDeptsModalOverlay}>
                <TouchableOpacity
                  style={StyleSheet.absoluteFill}
                  activeOpacity={1}
                  accessibilityRole="button"
                  accessibilityLabel="Close All Departments modal"
                  onPress={() => setIsAllDepartmentsModalOpen(false)}
                />
                <View
                  style={[
                    styles.allDeptsModalCard,
                    isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                  ]}
                >
                  <View style={styles.allDeptsModalHeader}>
                    <View style={{ flexDirection: 'row', alignItems: 'flex-start', flex: 1, minWidth: 0 }}>
                      <View style={styles.analyticsCardAccentBar} />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={styles.analyticsCardTitle}>All Departments</Text>
                        <Text style={styles.analyticsCardSubtitle}>Submission share by department</Text>
                      </View>
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                      <View
                        style={[
                          styles.allDeptsCountBadge,
                          isDarkMode && { backgroundColor: 'rgba(124, 58, 237, 0.22)' },
                        ]}
                      >
                        <Text
                          style={[
                            styles.allDeptsCountBadgeText,
                            isDarkMode && { color: '#DDD6FE' },
                          ]}
                        >
                          {allDepartmentsBreakdown.length} {allDepartmentsBreakdown.length === 1 ? 'Department' : 'Departments'}
                        </Text>
                      </View>
                      <TouchableOpacity
                        style={[
                          styles.allDeptsCloseIconBtn,
                          isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                        ]}
                        activeOpacity={0.75}
                        accessibilityRole="button"
                        accessibilityLabel="Close All Departments"
                        onPress={() => setIsAllDepartmentsModalOpen(false)}
                      >
                        <Ionicons name="close" size={18} color={isDarkMode ? '#CBD5E1' : '#64748B'} />
                      </TouchableOpacity>
                    </View>
                  </View>

                  <View
                    style={[
                      styles.allDeptsSearchBox,
                      isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                    ]}
                  >
                    <Ionicons name="search-outline" size={16} color="#94A3B8" style={{ marginRight: 8 }} />
                    <TextInput
                      style={[
                        styles.allDeptsSearchInput,
                        isDarkMode && { color: '#F8FAFC' },
                      ]}
                      placeholder="Search departments..."
                      placeholderTextColor="#94A3B8"
                      value={allDepartmentsSearchQuery}
                      onChangeText={setAllDepartmentsSearchQuery}
                    />
                    {allDepartmentsSearchQuery.length > 0 && (
                      <TouchableOpacity
                        onPress={() => setAllDepartmentsSearchQuery('')}
                        accessibilityRole="button"
                        accessibilityLabel="Clear department search"
                        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                      >
                        <Ionicons name="close-circle" size={16} color="#94A3B8" />
                      </TouchableOpacity>
                    )}
                  </View>

                  <ScrollView
                    style={styles.allDeptsScrollList}
                    contentContainerStyle={styles.allDeptsScrollContent}
                    showsVerticalScrollIndicator={true}
                  >
                    {(() => {
                      const q = allDepartmentsSearchQuery.trim().toLowerCase();
                      const filteredDepts = q
                        ? allDepartmentsBreakdown.filter((dept) =>
                            dept.name.toLowerCase().includes(q)
                          )
                        : allDepartmentsBreakdown;

                      if (filteredDepts.length === 0) {
                        return (
                          <View style={styles.allDeptsEmptyState}>
                            <Ionicons name="business-outline" size={32} color="#CBD5E1" />
                            <Text style={styles.allDeptsEmptyText}>
                              No departments match &ldquo;{allDepartmentsSearchQuery.trim()}&rdquo;
                            </Text>
                          </View>
                        );
                      }

                      return filteredDepts.map((dept, idx) => {
                        const pct = dept.percentage ?? (totalVolumeNumber > 0 ? Math.round((dept.count / totalVolumeNumber) * 100) : 0);
                        return (
                          <View key={`${dept.name}-${idx}`} style={styles.analyticsDeptRow}>
                            <View style={styles.analyticsDeptTitleRow}>
                              <Text style={styles.analyticsDeptTitle} numberOfLines={2}>
                                {dept.name}
                              </Text>
                              <Text style={styles.analyticsDeptPercent}>
                                {pct}%
                              </Text>
                            </View>
                            <View style={styles.analyticsDeptTrack}>
                              <View
                                style={[
                                  styles.analyticsDeptFill,
                                  { width: `${pct}%`, backgroundColor: pct > 0 ? '#7C3AED' : 'transparent' },
                                ]}
                              />
                            </View>
                            <Text style={styles.analyticsDeptCountText}>
                              {dept.count} Submissions
                            </Text>
                          </View>
                        );
                      });
                    })()}
                  </ScrollView>

                  <View
                    style={[
                      styles.allDeptsModalFooter,
                      isDarkMode && { borderTopColor: '#334155' },
                    ]}
                  >
                    <Text style={styles.allDeptsFooterTotalText}>
                      Total Submissions: <Text style={styles.allDeptsFooterTotalStrong}>{totalVolumeNumber}</Text>
                    </Text>
                    <TouchableOpacity
                      style={styles.allDeptsCloseFooterBtn}
                      activeOpacity={0.85}
                      onPress={() => setIsAllDepartmentsModalOpen(false)}
                    >
                      <Text style={styles.allDeptsCloseFooterBtnText}>Close</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            </Modal>
          </View>
        );
      })()}

      {/* ── AUDIT LOGS TAB ── */}
      {activeTab === 'audit-logs' && (() => {
        const filteredLogs = auditLogs.filter((log) => {
          const matchesQuery =
            (log.userName || '').toLowerCase().includes(auditSearchQuery.toLowerCase()) ||
            (log.description || '').toLowerCase().includes(auditSearchQuery.toLowerCase()) ||
            (log.eventType || '').toLowerCase().includes(auditSearchQuery.toLowerCase());
          if (!matchesQuery) return false;

          if (auditDateFilter === 'All Time') return true;

          // Parse log date reliably
          let logDate: Date | null = null;
          if (log.rawDate) {
            const d = new Date(log.rawDate);
            if (!isNaN(d.getTime())) logDate = d;
          }
          if (!logDate && log.date) {
            const d = new Date(log.date + 'T00:00:00');
            if (!isNaN(d.getTime())) logDate = d;
          }
          if (!logDate && log.timestamp) {
            const firstPart = String(log.timestamp).split(' - ')[0];
            const d = new Date(firstPart);
            if (!isNaN(d.getTime())) logDate = d;
          }
          if (!logDate) return true;

          const now = new Date();
          const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
          const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

          if (auditDateFilter === 'Today') {
            return logDate >= startOfToday && logDate <= endOfToday;
          }
          if (auditDateFilter === 'Yesterday') {
            const startOfYesterday = new Date(startOfToday.getTime() - 24 * 60 * 60 * 1000);
            const endOfYesterday = new Date(endOfToday.getTime() - 24 * 60 * 60 * 1000);
            return logDate >= startOfYesterday && logDate <= endOfYesterday;
          }
          if (auditDateFilter === 'Last 7 Days') {
            const startOf7Days = new Date(startOfToday.getTime() - 6 * 24 * 60 * 60 * 1000);
            return logDate >= startOf7Days && logDate <= endOfToday;
          }
          if (auditDateFilter === 'Last 30 Days' || auditDateFilter === 'This Month') {
            const startOf30Days = new Date(startOfToday.getTime() - 29 * 24 * 60 * 60 * 1000);
            return logDate >= startOf30Days && logDate <= endOfToday;
          }
          if (auditDateFilter === 'Custom Range') {
            if (auditCustomStartDate) {
              const start = new Date(auditCustomStartDate + 'T00:00:00');
              if (!isNaN(start.getTime()) && logDate < start) return false;
            }
            if (auditCustomEndDate) {
              const end = new Date(auditCustomEndDate + 'T23:59:59');
              if (!isNaN(end.getTime()) && logDate > end) return false;
            }
            return true;
          }

          return true;
        });

        return (
          <View style={{ gap: Spacing.lg }}>

            {/* Main Table Card */}
            <Card style={[styles.userCard, { overflow: 'visible', position: 'relative', zIndex: 100 }]}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 18, position: 'relative', zIndex: 500 }}>
                <View style={{ gap: 2 }}>
                  <Text style={styles.sectionHeader}>Activity Log Records</Text>
                  <Text style={{ fontSize: 13, color: Colors.textSecondary }}>
                    Review institutional events, security audits, and administrative operations.
                  </Text>
                </View>

                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10, width: !isTablet ? '100%' : 'auto', position: 'relative', zIndex: 600 }}>
                  {/* Search input */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', flex: !isTablet ? 1 : undefined, minWidth: !isTablet ? 180 : 260, height: 38, backgroundColor: '#F9FAFB', borderWidth: 1, borderColor: Colors.border, borderRadius: 8, paddingHorizontal: 12 }}>
                    <Ionicons name="search-outline" size={16} color={Colors.textSecondary} style={{ marginRight: 8 }} />
                    <TextInput
                      style={{ flex: 1, fontSize: 13, color: Colors.textPrimary, outlineStyle: 'none' } as any}
                      placeholder="Search audit logs..."
                      placeholderTextColor="#9CA3AF"
                      value={auditSearchQuery}
                      onChangeText={setAuditSearchQuery}
                    />
                    {auditSearchQuery.length > 0 && (
                      <TouchableOpacity onPress={() => setAuditSearchQuery('')}>
                        <Ionicons name="close-circle" size={16} color="#9CA3AF" />
                      </TouchableOpacity>
                    )}
                  </View>

                  {/* Date Filter Dropdown */}
                  <View style={{ position: 'relative', zIndex: isAuditDateDropdownOpen ? 1000 : 50 }}>
                    {isAuditDateDropdownOpen && (
                      Platform.OS === 'web' ? (
                        <TouchableOpacity
                          activeOpacity={1}
                          onPress={() => setIsAuditDateDropdownOpen(false)}
                          style={{
                            position: 'fixed' as any,
                            top: 0,
                            left: 0,
                            right: 0,
                            bottom: 0,
                            zIndex: 99990,
                          }}
                        />
                      ) : (
                        <TouchableOpacity
                          activeOpacity={1}
                          onPress={() => setIsAuditDateDropdownOpen(false)}
                          style={{
                            position: 'absolute',
                            top: -1000,
                            left: -1000,
                            right: -1000,
                            bottom: -1000,
                            zIndex: 99990,
                          }}
                        />
                      )
                    )}

                    <TouchableOpacity
                      onPress={() => {
                        if (!isAuditDateDropdownOpen) {
                          setTempAuditStartDate(auditCustomStartDate);
                          setTempAuditEndDate(auditCustomEndDate);
                        }
                        setIsAuditDateDropdownOpen(prev => !prev);
                      }}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        height: 38,
                        paddingHorizontal: 12,
                        backgroundColor: auditDateFilter !== 'All Time' ? '#EEF2FF' : '#F9FAFB',
                        borderWidth: 1,
                        borderColor: auditDateFilter !== 'All Time' ? '#6366F1' : Colors.border,
                        borderRadius: 8,
                      }}
                    >
                      <Ionicons name="calendar-outline" size={16} color={auditDateFilter !== 'All Time' ? '#4F46E5' : '#6B7280'} />
                      <Text style={{ fontSize: 13, fontWeight: auditDateFilter !== 'All Time' ? '700' : '500', color: auditDateFilter !== 'All Time' ? '#4F46E5' : Colors.textPrimary }}>
                        {auditDateFilter}
                      </Text>
                      <Ionicons name={isAuditDateDropdownOpen ? "chevron-up" : "chevron-down"} size={14} color={auditDateFilter !== 'All Time' ? '#4F46E5' : '#6B7280'} />
                    </TouchableOpacity>

                    {isAuditDateDropdownOpen && (
                      <View style={{
                        position: 'absolute',
                        top: 44,
                        right: 0,
                        backgroundColor: '#FFFFFF',
                        borderWidth: 1,
                        borderColor: '#E2E8F0',
                        borderRadius: 12,
                        paddingVertical: 8,
                        paddingHorizontal: 8,
                        width: 220,
                        shadowColor: '#000',
                        shadowOffset: { width: 0, height: 8 },
                        shadowOpacity: 0.16,
                        shadowRadius: 16,
                        elevation: 50,
                        zIndex: 99999,
                      }}>
                        {(['All Time', 'Today', 'Yesterday', 'Last 7 Days', 'Last 30 Days'] as const).map(option => {
                          const isSelected = auditDateFilter === option;
                          return (
                            <TouchableOpacity
                              key={option}
                              onPress={() => {
                                setAuditDateFilter(option);
                                setAuditCustomStartDate('');
                                setAuditCustomEndDate('');
                                setTempAuditStartDate('');
                                setTempAuditEndDate('');
                                setIsAuditDateDropdownOpen(false);
                              }}
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                paddingHorizontal: 12,
                                paddingVertical: 8,
                                borderRadius: 6,
                                backgroundColor: isSelected ? '#F1F5F9' : 'transparent',
                              }}
                            >
                              <Text style={{
                                fontSize: 13,
                                fontWeight: isSelected ? '600' : '400',
                                color: isSelected ? '#0F172A' : '#334155',
                              }}>
                                {option}
                              </Text>
                              {isSelected && <Ionicons name="checkmark" size={15} color="#0F172A" />}
                            </TouchableOpacity>
                          );
                        })}

                        {/* Custom Range Option */}
                        <TouchableOpacity
                          onPress={() => {
                            setAuditDateFilter('Custom Range');
                            setTempAuditStartDate(auditCustomStartDate);
                            setTempAuditEndDate(auditCustomEndDate);
                          }}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            paddingHorizontal: 12,
                            paddingVertical: 8,
                            borderRadius: 8,
                            borderWidth: auditDateFilter === 'Custom Range' ? 1.5 : 0,
                            borderColor: '#0F172A',
                            backgroundColor: auditDateFilter === 'Custom Range' ? '#F8FAFC' : 'transparent',
                            marginTop: 2,
                          }}
                        >
                          <Text style={{
                            fontSize: 13,
                            fontWeight: auditDateFilter === 'Custom Range' ? '700' : '400',
                            color: auditDateFilter === 'Custom Range' ? '#0F172A' : '#334155',
                          }}>
                            Custom Range
                          </Text>
                          {auditDateFilter === 'Custom Range' && (
                            <Ionicons name="checkmark" size={15} color="#0F172A" />
                          )}
                        </TouchableOpacity>

                        {/* Custom Date Inputs when Custom Range is active */}
                        {auditDateFilter === 'Custom Range' && (
                          <View style={{ marginTop: 8, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#E2E8F0', paddingHorizontal: 4 }}>
                            <Text style={{ fontSize: 12, fontWeight: '500', color: '#64748B', marginBottom: 4 }}>
                              Start Date
                            </Text>
                            {Platform.OS === 'web' ? (
                              <input
                                type="date"
                                value={tempAuditStartDate}
                                onChange={(e: any) => setTempAuditStartDate(e.target.value)}
                                style={{
                                  width: '100%',
                                  height: 36,
                                  padding: '0 10px',
                                  borderRadius: 8,
                                  border: '1px solid #CBD5E1',
                                  fontSize: 13,
                                  color: '#0F172A',
                                  backgroundColor: '#FFFFFF',
                                  outline: 'none',
                                  boxSizing: 'border-box',
                                  marginBottom: 8,
                                  fontFamily: 'inherit',
                                }}
                              />
                            ) : (
                              <TextInput
                                placeholder="YYYY-MM-DD"
                                value={tempAuditStartDate}
                                onChangeText={setTempAuditStartDate}
                                style={{ height: 36, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF', fontSize: 13, color: '#0F172A', marginBottom: 8 }}
                              />
                            )}

                            <Text style={{ fontSize: 12, fontWeight: '500', color: '#64748B', marginBottom: 4 }}>
                              End Date
                            </Text>
                            {Platform.OS === 'web' ? (
                              <input
                                type="date"
                                value={tempAuditEndDate}
                                onChange={(e: any) => setTempAuditEndDate(e.target.value)}
                                style={{
                                  width: '100%',
                                  height: 36,
                                  padding: '0 10px',
                                  borderRadius: 8,
                                  border: '1px solid #CBD5E1',
                                  fontSize: 13,
                                  color: '#0F172A',
                                  backgroundColor: '#FFFFFF',
                                  outline: 'none',
                                  boxSizing: 'border-box',
                                  marginBottom: 12,
                                  fontFamily: 'inherit',
                                }}
                              />
                            ) : (
                              <TextInput
                                placeholder="YYYY-MM-DD"
                                value={tempAuditEndDate}
                                onChangeText={setTempAuditEndDate}
                                style={{ height: 36, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF', fontSize: 13, color: '#0F172A', marginBottom: 12 }}
                              />
                            )}

                            <TouchableOpacity
                              onPress={() => {
                                setAuditCustomStartDate(tempAuditStartDate);
                                setAuditCustomEndDate(tempAuditEndDate);
                                setAuditDateFilter('Custom Range');
                                setIsAuditDateDropdownOpen(false);
                              }}
                              style={{
                                backgroundColor: '#0B2545',
                                height: 36,
                                borderRadius: 8,
                                alignItems: 'center',
                                justifyContent: 'center',
                                width: '100%',
                              }}
                            >
                              <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '700' }}>
                                Apply
                              </Text>
                            </TouchableOpacity>
                          </View>
                        )}
                      </View>
                    )}
                  </View>

                  {/* Export Button */}
                  <TouchableOpacity style={{ flexDirection: 'row', alignItems: 'center', height: 38, paddingHorizontal: 14, backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border, borderRadius: 8, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.05, shadowRadius: 2, elevation: 1 }} onPress={() => handleExportAuditLogs(filteredLogs)}>
                    <Ionicons name="download-outline" size={16} color="#374151" style={{ marginRight: 6 }} />
                    <Text style={{ fontSize: 13, fontWeight: '600', color: Colors.textPrimary }}>Export CSV</Text>
                  </TouchableOpacity>
                </View>

                {/* Active Filters Bar */}
                {(auditDateFilter !== 'All Time' || auditSearchQuery.trim().length > 0) && (
                  <View style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                    paddingVertical: 6,
                    paddingHorizontal: 10,
                    backgroundColor: '#F8FAFC',
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: '#E2E8F0',
                    width: '100%',
                  }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <Text style={{ fontSize: 12, color: '#64748B' }}>
                        Showing <Text style={{ fontWeight: '700', color: '#0F172A' }}>{filteredLogs.length}</Text> of {auditLogs.length} records
                      </Text>
                      {auditDateFilter !== 'All Time' && (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#EEF2FF', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 12, borderWidth: 1, borderColor: '#C7D2FE' }}>
                          <Text style={{ fontSize: 11, fontWeight: '600', color: '#4F46E5' }}>
                            📅 {auditDateFilter === 'Custom Range' && (auditCustomStartDate || auditCustomEndDate)
                              ? `Custom Range (${auditCustomStartDate || 'Start'} to ${auditCustomEndDate || 'End'})`
                              : auditDateFilter}
                          </Text>
                          <TouchableOpacity onPress={() => {
                            setAuditDateFilter('All Time');
                            setAuditCustomStartDate('');
                            setAuditCustomEndDate('');
                            setTempAuditStartDate('');
                            setTempAuditEndDate('');
                          }}>
                            <Ionicons name="close-circle" size={14} color="#6366F1" />
                          </TouchableOpacity>
                        </View>
                      )}
                      {auditSearchQuery.trim().length > 0 && (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#F3F4F6', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 12, borderWidth: 1, borderColor: '#E5E7EB' }}>
                          <Text style={{ fontSize: 11, fontWeight: '600', color: '#374151' }}>🔍 "{auditSearchQuery}"</Text>
                          <TouchableOpacity onPress={() => setAuditSearchQuery('')}>
                            <Ionicons name="close-circle" size={14} color="#9CA3AF" />
                          </TouchableOpacity>
                        </View>
                      )}
                    </View>

                    <TouchableOpacity
                      onPress={() => {
                        setAuditDateFilter('All Time');
                        setAuditCustomStartDate('');
                        setAuditCustomEndDate('');
                        setTempAuditStartDate('');
                        setTempAuditEndDate('');
                        setAuditSearchQuery('');
                      }}
                    >
                      <Text style={{ fontSize: 12, fontWeight: '600', color: '#6366F1' }}>Reset all filters</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>

              {/* Logs Table Matching Screenshot */}
              <View style={[styles.table, { position: 'relative', zIndex: 1 }]}>
                {isTablet ? (
                  /* Desktop / Tablet Table View */
                  <>
                    <View style={[{ flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: Colors.border, paddingVertical: 12 }]}>
                      <Text style={{ flex: 1.8, fontSize: FontSize.xs + 1, fontWeight: 'bold', color: Colors.textPrimary }}>Timestamp</Text>
                      <Text style={{ flex: 2, fontSize: FontSize.xs + 1, fontWeight: 'bold', color: Colors.textPrimary }}>User</Text>
                      <Text style={{ flex: 1.5, fontSize: FontSize.xs + 1, fontWeight: 'bold', color: Colors.textPrimary }}>Action</Text>
                      <Text style={{ flex: 4, fontSize: FontSize.xs + 1, fontWeight: 'bold', color: Colors.textPrimary }}>Details</Text>
                    </View>

                    {auditLoading && filteredLogs.length === 0 && (
                      <View style={{ paddingVertical: 28, alignItems: 'center', gap: 8 }}>
                        <ActivityIndicator color={Colors.primary} />
                        <Text style={{ color: Colors.textSecondary, fontSize: FontSize.sm, fontWeight: '600' }}>Loading activity records...</Text>
                      </View>
                    )}

                    {!auditLoading && filteredLogs.map((log) => (
                      <TouchableOpacity key={log.id} onPress={() => setSelectedAuditLog(log)} style={[{ flexDirection: 'row', alignItems: 'center', paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: Colors.background }]}>
                        {/* Timestamp */}
                        <Text style={{ flex: 1.8, fontSize: FontSize.xs + 1, color: Colors.textSecondary }}>{log.timestamp}</Text>

                        {/* User */}
                        <Text style={{ flex: 2, fontSize: FontSize.xs + 1, fontWeight: 'bold', color: Colors.textPrimary }}>{log.userName}</Text>

                        {/* Action */}
                        <View style={{ flex: 1.5 }}>
                          <View style={{ alignSelf: 'flex-start', backgroundColor: log.badgeBg || '#F3E8FF', paddingHorizontal: 12, paddingVertical: 5, borderRadius: 12 }}>
                            <Text style={{ fontSize: 11, fontWeight: 'bold', color: log.badgeColor || '#7C3AED' }}>{String(log.eventType || '').replace(/_/g, ' ')}</Text>
                          </View>
                        </View>

                        {/* Details */}
                        <Text numberOfLines={2} style={{ flex: 4, fontSize: FontSize.xs + 1, color: Colors.textPrimary, lineHeight: 20 }}>{log.description}</Text>
                      </TouchableOpacity>
                    ))}
                  </>
                ) : (
                  /* Mobile / iOS View: Responsive Card View (Zero Overlap) */
                  <View style={{ gap: 10, paddingVertical: 8 }}>
                    {auditLoading && filteredLogs.length === 0 && (
                      <View style={{ paddingVertical: 28, alignItems: 'center', gap: 8 }}>
                        <ActivityIndicator color={Colors.primary} />
                        <Text style={{ color: Colors.textSecondary, fontSize: FontSize.sm, fontWeight: '600' }}>Loading activity records...</Text>
                      </View>
                    )}

                    {!auditLoading && filteredLogs.map((log) => (
                      <TouchableOpacity
                        key={log.id}
                        onPress={() => setSelectedAuditLog(log)}
                        activeOpacity={0.7}
                        style={{
                          backgroundColor: '#F8FAFC',
                          borderRadius: 10,
                          borderWidth: 1,
                          borderColor: '#E2E8F0',
                          padding: 12,
                          gap: 8,
                        }}
                      >
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                          <Text style={{ fontSize: 13, fontWeight: '700', color: Colors.textPrimary, flex: 1, marginRight: 8 }} numberOfLines={1}>
                            {log.userName}
                          </Text>
                          <View style={{ backgroundColor: log.badgeBg || '#F3E8FF', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 10 }}>
                            <Text style={{ fontSize: 10, fontWeight: '700', color: log.badgeColor || '#7C3AED' }}>
                              {String(log.eventType || '').replace(/_/g, ' ')}
                            </Text>
                          </View>
                        </View>

                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                          <Ionicons name="time-outline" size={12} color="#64748B" />
                          <Text style={{ fontSize: 11, color: '#64748B' }}>{log.timestamp}</Text>
                        </View>

                        <Text style={{ fontSize: 12, color: Colors.textPrimary, lineHeight: 18, marginTop: 2 }} numberOfLines={3}>
                          {log.description}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                )}

                {!auditLoading && filteredLogs.length === 0 && (
                  <View style={{ paddingVertical: 36, alignItems: 'center', gap: 8 }}>
                    <Ionicons name="calendar-clear-outline" size={32} color="#94A3B8" />
                    <Text style={{ color: Colors.textSecondary, fontSize: FontSize.sm, fontWeight: '700' }}>
                      {auditDateFilter !== 'All Time' || auditSearchQuery.trim()
                        ? 'No activity records match your filter criteria'
                        : 'No activity records found'}
                    </Text>
                    <Text style={{ color: Colors.textMuted, fontSize: FontSize.xs, textAlign: 'center', maxWidth: 420 }}>
                      {auditDateFilter !== 'All Time' || auditSearchQuery.trim()
                        ? 'Try choosing a broader date range or clearing your search keywords.'
                        : 'New logins, content actions, account changes, and settings updates will appear here.'}
                    </Text>
                    {(auditDateFilter !== 'All Time' || auditSearchQuery.trim()) && (
                      <TouchableOpacity
                        onPress={() => {
                          setAuditDateFilter('All Time');
                          setAuditCustomStartDate('');
                          setAuditCustomEndDate('');
                          setAuditSearchQuery('');
                        }}
                        style={{ marginTop: 6, paddingHorizontal: 14, paddingVertical: 8, backgroundColor: '#EEF2FF', borderRadius: 8, borderWidth: 1, borderColor: '#C7D2FE' }}
                      >
                        <Text style={{ fontSize: 12, fontWeight: '700', color: '#4F46E5' }}>Reset All Filters</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                )}
              </View>
            </Card>
          </View>
        );
      })()}

      {/* ── AUDIT LOG DETAILS MODAL ── */}
      {selectedAuditLog && (
        <Modal visible={!!selectedAuditLog} transparent animationType="fade">
          <View style={{ flex: 1, backgroundColor: 'rgba(17, 24, 39, 0.5)', justifyContent: 'center', alignItems: 'center', padding: 20 }}>
            <View style={{ width: '100%', maxWidth: 580, backgroundColor: Colors.surface, borderRadius: 16, overflow: 'hidden', shadowColor: '#000', shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.15, shadowRadius: 20, elevation: 10 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: Colors.background }}>
                <Text style={{ fontSize: FontSize.md + 1, fontWeight: 'bold', color: Colors.textPrimary }}>Audit Log Entry Inspection</Text>
                <TouchableOpacity onPress={() => setSelectedAuditLog(null)}>
                  <Ionicons name="close" size={20} color={Colors.textPrimary} />
                </TouchableOpacity>
              </View>

              <ScrollView style={{ maxHeight: 480 }} contentContainerStyle={{ padding: 20, gap: 14 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <View style={{ backgroundColor: selectedAuditLog.badgeBg, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 4 }}>
                    <Text style={{ fontSize: 11, fontWeight: 'bold', color: selectedAuditLog.badgeColor }}>{selectedAuditLog.eventType}</Text>
                  </View>
                  <Text style={{ fontSize: FontSize.xs, color: Colors.textSecondary }}>{selectedAuditLog.timestamp}</Text>
                </View>

                <View style={{ padding: 12, backgroundColor: '#F9FAFB', borderRadius: BorderRadius.md, borderWidth: 1, borderColor: Colors.border, gap: 6 }}>
                  <Text style={{ fontSize: 10, fontWeight: 'bold', color: Colors.textSecondary, textTransform: 'uppercase' }}>Actor Details</Text>
                  <Text style={{ fontSize: FontSize.sm, fontWeight: 'bold', color: Colors.textPrimary }}>{selectedAuditLog.userName} ({selectedAuditLog.userRole})</Text>
                  <Text style={{ fontSize: FontSize.xs, color: Colors.textSecondary }}>{selectedAuditLog.userEmail}</Text>
                </View>

                <View style={{ gap: 4 }}>
                  <Text style={{ fontSize: 10, fontWeight: 'bold', color: Colors.textSecondary, textTransform: 'uppercase' }}>Description</Text>
                  <Text style={{ fontSize: FontSize.sm, color: Colors.textPrimary, lineHeight: 20 }}>{selectedAuditLog.description}</Text>
                </View>

                <View style={{ flexDirection: 'row', gap: 12 }}>
                  <View style={{ flex: 1, padding: 10, backgroundColor: '#F8FAFC', borderRadius: BorderRadius.md, borderWidth: 1, borderColor: '#E2E8F0' }}>
                    <Text style={{ fontSize: 10, fontWeight: 'bold', color: Colors.textSecondary }}>IP ADDRESS</Text>
                    <Text style={{ fontSize: FontSize.xs + 1, color: Colors.textPrimary, marginTop: 2 }}>{selectedAuditLog.ipAddress}</Text>
                  </View>
                  <View style={{ flex: 1, padding: 10, backgroundColor: '#F8FAFC', borderRadius: BorderRadius.md, borderWidth: 1, borderColor: '#E2E8F0' }}>
                    <Text style={{ fontSize: 10, fontWeight: 'bold', color: Colors.textSecondary }}>DEVICE / BROWSER</Text>
                    <Text style={{ fontSize: FontSize.xs + 1, color: Colors.textPrimary, marginTop: 2 }}>{selectedAuditLog.device}</Text>
                  </View>
                </View>

                {selectedAuditLog.payload && (
                  <View style={{ gap: 6 }}>
                    <Text style={{ fontSize: 10, fontWeight: 'bold', color: Colors.textSecondary, textTransform: 'uppercase' }}>Event Metadata Payload</Text>
                    <View style={{ backgroundColor: '#1E293B', padding: 12, borderRadius: 8 }}>
                      <Text style={{ fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace', fontSize: 11, color: '#38BDF8' }}>
                        {selectedAuditLog.payload}
                      </Text>
                    </View>
                  </View>
                )}
              </ScrollView>

              <View style={{ paddingHorizontal: 20, paddingVertical: 14, borderTopWidth: 1, borderTopColor: Colors.background, backgroundColor: '#FAFAFA', alignItems: 'flex-end' }}>
                <TouchableOpacity onPress={() => setSelectedAuditLog(null)} style={{ paddingHorizontal: 16, paddingVertical: 8, borderRadius: BorderRadius.md, borderWidth: 1, borderColor: '#D1D5DB', backgroundColor: Colors.surface }}>
                  <Text style={{ fontSize: FontSize.xs + 1, fontWeight: 'medium', color: Colors.textPrimary }}>Close</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>
      )}

      {/* ── POST PREVIEW MODAL ── */}
      <Modal visible={!!previewPost} transparent animationType="fade">
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center', padding: 20 }}>
          <View style={{ width: '100%', maxWidth: 960, maxHeight: '92%', backgroundColor: '#fff', borderRadius: 16, padding: 24, shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 24, elevation: 12 }}>
            {/* Header */}
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <Text style={{ fontSize: 18, fontWeight: '700', color: Colors.textPrimary }}>Content Request Preview</Text>
              <TouchableOpacity onPress={() => setPreviewPost(null)} style={{ padding: 4, borderRadius: 6 }}>
                <Ionicons name="close" size={24} color="#64748B" />
              </TouchableOpacity>
            </View>

            {/* Platform Live Preview Choices (3 Tabs: Facebook, Instagram, Website) */}
            <View style={{ flexDirection: 'row', backgroundColor: '#F1F5F9', borderRadius: 8, padding: 4, marginBottom: 18 }}>
              <TouchableOpacity
                onPress={() => setPreviewPlatformTab('facebook')}
                activeOpacity={0.8}
                style={{
                  flex: 1,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  paddingVertical: 8,
                  borderRadius: 6,
                  backgroundColor: previewPlatformTab === 'facebook' ? '#FFFFFF' : 'transparent',
                  borderWidth: previewPlatformTab === 'facebook' ? 1 : 0,
                  borderColor: previewPlatformTab === 'facebook' ? '#E2E8F0' : 'transparent',
                  shadowColor: '#000',
                  shadowOpacity: previewPlatformTab === 'facebook' ? 0.04 : 0,
                  shadowRadius: 2,
                  elevation: previewPlatformTab === 'facebook' ? 1 : 0,
                }}
              >
                <Ionicons name="logo-facebook" size={16} color={previewPlatformTab === 'facebook' ? '#1877F2' : '#64748B'} />
                <Text style={{ fontSize: 13, fontWeight: previewPlatformTab === 'facebook' ? '700' : '500', color: previewPlatformTab === 'facebook' ? '#1877F2' : '#475569' }}>
                  Facebook
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                onPress={() => setPreviewPlatformTab('instagram')}
                activeOpacity={0.8}
                style={{
                  flex: 1,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  paddingVertical: 8,
                  borderRadius: 6,
                  backgroundColor: previewPlatformTab === 'instagram' ? '#FFFFFF' : 'transparent',
                  borderWidth: previewPlatformTab === 'instagram' ? 1 : 0,
                  borderColor: previewPlatformTab === 'instagram' ? '#E2E8F0' : 'transparent',
                  shadowColor: '#000',
                  shadowOpacity: previewPlatformTab === 'instagram' ? 0.04 : 0,
                  shadowRadius: 2,
                  elevation: previewPlatformTab === 'instagram' ? 1 : 0,
                }}
              >
                <Ionicons name="logo-instagram" size={16} color={previewPlatformTab === 'instagram' ? '#E1306C' : '#64748B'} />
                <Text style={{ fontSize: 13, fontWeight: previewPlatformTab === 'instagram' ? '700' : '500', color: previewPlatformTab === 'instagram' ? '#E1306C' : '#475569' }}>
                  Instagram
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                onPress={() => setPreviewPlatformTab('wordpress')}
                activeOpacity={0.8}
                style={{
                  flex: 1,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  paddingVertical: 8,
                  borderRadius: 6,
                  backgroundColor: previewPlatformTab === 'wordpress' ? '#FFFFFF' : 'transparent',
                  borderWidth: previewPlatformTab === 'wordpress' ? 1 : 0,
                  borderColor: previewPlatformTab === 'wordpress' ? '#E2E8F0' : 'transparent',
                  shadowColor: '#000',
                  shadowOpacity: previewPlatformTab === 'wordpress' ? 0.04 : 0,
                  shadowRadius: 2,
                  elevation: previewPlatformTab === 'wordpress' ? 1 : 0,
                }}
              >
                <Ionicons name="globe-outline" size={16} color={previewPlatformTab === 'wordpress' ? '#21759B' : '#64748B'} />
                <Text style={{ fontSize: 13, fontWeight: previewPlatformTab === 'wordpress' ? '700' : '500', color: previewPlatformTab === 'wordpress' ? '#21759B' : '#475569' }}>
                  Website
                </Text>
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false}>
              <View style={{ flexDirection: isTablet ? 'row' : 'column', gap: 28, alignItems: 'flex-start' }}>
                {/* ── LEFT COLUMN: Social Media Preview Card ── */}
                <View style={{ flex: isTablet ? 1.05 : undefined, width: isTablet ? undefined : '100%' }}>
                  {(() => {
                    const checklist = previewPost?.imc_branding_checklist || previewPost?.rawPost?.imc_branding_checklist;
                    const hasReplacementMedia = Boolean(
                      checklist?.has_replacement_media &&
                      Array.isArray(checklist?.final_media) &&
                      checklist.final_media.length > 0
                    );
                    const rawList = hasReplacementMedia
                      ? checklist.final_media
                      : (previewPost?.media?.length ? previewPost.media : (previewPost?.rawPost?.media || []));
                    const validList = getImageUrisFromMedia(Array.isArray(rawList) ? rawList : []);
                    const previewPostImages = validList.length > 0
                      ? validList
                      : (previewPost?.image ? [resolveImageUrl(previewPost.image) || previewPost.image] : []);

                    const refinedCaption = checklist?.refined_caption;
                    const originalCaption = checklist?.original_caption;
                    const effectiveCaption = refinedCaption || previewPost?.rawPost?.caption_narrative || previewPost?.rawPost?.description || previewPost?.title || '';
                    const isCaptionRefined = Boolean(refinedCaption && originalCaption && refinedCaption.trim() !== originalCaption.trim());

                    return (
                      <>
                        {/* FACEBOOK PREVIEW MOCKUP (Default & Matching User Photo) */}
                        {previewPlatformTab === 'facebook' && (
                          <View style={{
                            borderWidth: 1,
                            borderColor: '#E2E8F0',
                            borderRadius: 12,
                            backgroundColor: '#FFFFFF',
                            overflow: 'hidden',
                            shadowColor: '#000',
                            shadowOffset: { width: 0, height: 2 },
                            shadowOpacity: 0.04,
                            shadowRadius: 8,
                            elevation: 2,
                          }}>
                            {/* FB Header */}
                            <View style={{ flexDirection: 'row', alignItems: 'center', padding: 14, gap: 10 }}>
                              <View style={{ width: 44, height: 44, borderRadius: 22, overflow: 'hidden', backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E8F0' }}>
                                <Image source={require('../../../assets/images/jmc_logo.png')} style={{ width: '100%', height: '100%' }} resizeMode="contain" />
                              </View>
                              <View style={{ flex: 1 }}>
                                <Text style={{ fontSize: 14, fontWeight: '700', color: '#0F172A' }}>
                                  Jose Maria College Foundation, Inc.
                                </Text>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 }}>
                                  <Text style={{ fontSize: 12, color: '#64748B' }}>{previewPost?.department || 'BSA'}</Text>
                                  <Text style={{ fontSize: 12, color: '#64748B' }}>• Just now •</Text>
                                  <Ionicons name="earth" size={13} color="#64748B" />
                                </View>
                              </View>
                            </View>

                            {/* FB Caption / Narrative */}
                            {effectiveCaption ? (
                              <View style={{ paddingHorizontal: 14, paddingBottom: 14, paddingTop: 2 }}>
                                <FormattedText style={{ fontSize: 13.5, color: '#1E293B', lineHeight: 20 }}>
                                  {effectiveCaption}
                                </FormattedText>
                              </View>
                            ) : null}

                            {/* FB Media / Image Grid */}
                            {previewPostImages.length > 0 && (
                              <View style={{ width: '100%' }}>
                                <FacebookMediaGrid
                                  images={previewPostImages}
                                  onImagePress={(uri) => setFullScreenImage(uri)}
                                />
                              </View>
                            )}
                          </View>
                        )}

                        {/* INSTAGRAM PREVIEW MOCKUP */}
                        {previewPlatformTab === 'instagram' && (
                          <View style={{ borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 12, backgroundColor: '#FFFFFF', overflow: 'hidden' }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', padding: 12, gap: 10, borderBottomWidth: 1, borderBottomColor: '#F1F5F9' }}>
                              <View style={{ width: 38, height: 38, borderRadius: 19, padding: 2, borderWidth: 2, borderColor: '#E1306C', alignItems: 'center', justifyContent: 'center' }}>
                                <Image source={require('../../../assets/images/jmc_logo.png')} style={{ width: '100%', height: '100%', borderRadius: 15 }} resizeMode="cover" />
                              </View>
                              <View style={{ flex: 1 }}>
                                <Text style={{ fontSize: 13, fontWeight: '700', color: '#262626' }}>jmc_official</Text>
                                <Text style={{ fontSize: 11, color: '#8E8E8E' }}>{previewPost?.department || 'Davao City, Philippines'}</Text>
                              </View>
                              <Ionicons name="ellipsis-horizontal" size={18} color="#262626" />
                            </View>
                            {previewPostImages.length > 0 && (
                              <InstagramMediaCarousel
                                images={previewPostImages}
                                onImagePress={(uri) => setFullScreenImage(uri)}
                              />
                            )}
                            <View style={{ padding: 12 }}>
                              <FormattedText style={{ fontSize: 13, color: '#262626', lineHeight: 18 }}>
                                {'<b>jmc_official </b>' + effectiveCaption}
                              </FormattedText>
                            </View>
                          </View>
                        )}

                        {/* WEBSITE PREVIEW MOCKUP */}
                        {previewPlatformTab === 'wordpress' && (
                          <View style={{ borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 12, backgroundColor: '#FFFFFF', overflow: 'hidden', padding: 16 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 10, backgroundColor: '#F0F9FF', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, alignSelf: 'flex-start' }}>
                              <Ionicons name="globe-outline" size={14} color="#21759B" />
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#21759B' }}>Website Article Preview</Text>
                            </View>
                            <Text style={{ fontSize: 18, fontWeight: '800', color: '#1E293B', marginBottom: 6 }}>{stripEmojis(previewPost?.title || '')}</Text>
                            <Text style={{ fontSize: 11, color: '#64748B', marginBottom: 12 }}>
                              By {previewPost?.requestedBy || 'JMCFI Admin'} • {previewPost?.department || 'News'} • {previewPost?.requestedOn}
                            </Text>
                            {(previewPostImages[0] || previewPost?.image) && (
                              <TouchableOpacity onPress={() => setFullScreenImage(previewPostImages[0] || previewPost.image)} activeOpacity={0.9} style={{ marginBottom: 12 }}>
                                <Image source={{ uri: previewPostImages[0] || previewPost.image }} resizeMode="cover" style={{ width: '100%', height: 220, borderRadius: 8, backgroundColor: '#F3F4F6' }} />
                              </TouchableOpacity>
                            )}
                            <FormattedText style={{ fontSize: 13, color: '#334155', lineHeight: 20 }}>
                              {stripEmojis(effectiveCaption) || 'No article content provided.'}
                            </FormattedText>
                          </View>
                        )}

                        {isCaptionRefined && (
                          <View style={{ marginTop: 12, padding: 12, borderRadius: 10, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0' }}>
                            <Text style={{ fontSize: 11, fontWeight: '700', color: '#64748B', textTransform: 'uppercase', marginBottom: 4 }}>
                              Original Requestor Caption (Before IMC Refinement)
                            </Text>
                            <FormattedText style={{ fontSize: 12.5, color: '#475569', lineHeight: 18 }}>
                              {originalCaption}
                            </FormattedText>
                          </View>
                        )}
                      </>
                    );
                  })()}
                </View>

                {/* ── RIGHT COLUMN: Post Details & Approval Timeline ── */}
                <View style={{ flex: isTablet ? 1 : undefined, width: isTablet ? undefined : '100%', paddingRight: isTablet ? 12 : 0 }}>
                  {/* Title */}
                  <Text style={{ fontSize: 22, fontWeight: '800', color: '#0F172A', marginBottom: 8, lineHeight: 28 }}>
                    {previewPost?.title}
                  </Text>

                  {/* Request Posted On */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 18 }}>
                    <Ionicons name="calendar-outline" size={16} color="#475569" />
                    <Text style={{ fontSize: 13, fontWeight: '600', color: '#475569' }}>
                      Request posted on {previewPost?.requestedOn} at {previewPost?.requestedTime}
                    </Text>
                  </View>

                  {/* Key-Value Details List */}
                  <View style={{ gap: 12, marginBottom: 22 }}>
                    {/* Department */}
                    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                      <Text style={{ fontSize: 13, color: '#64748B', width: 110, fontWeight: '500' }}>Department</Text>
                      <View style={{ backgroundColor: '#F1F5F9', paddingHorizontal: 10, paddingVertical: 3, borderRadius: 6 }}>
                        <Text style={{ fontSize: 12, fontWeight: '700', color: '#1E293B' }}>{previewPost?.department}</Text>
                      </View>
                    </View>

                    {/* Requested By */}
                    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                      <Text style={{ fontSize: 13, color: '#64748B', width: 110, fontWeight: '500' }}>Requested By</Text>
                      <Text style={{ fontSize: 13, fontWeight: '700', color: '#0F172A' }}>{previewPost?.requestedBy}</Text>
                    </View>

                    {/* Requested On */}
                    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                      <Text style={{ fontSize: 13, color: '#64748B', width: 110, fontWeight: '500' }}>Requested On</Text>
                      <Text style={{ fontSize: 13, color: '#1E293B', fontWeight: '500' }}>
                        {previewPost?.requestedOn} {previewPost?.requestedTime}
                      </Text>
                    </View>

                    {/* Requested to Publish On */}
                    {(previewPost?.preferred_schedule_at || previewPost?.rawPost?.preferred_schedule_at) && (
                      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                        <Text style={{ fontSize: 13, color: '#64748B', width: 110, fontWeight: '500' }}>Requested to Publish On</Text>
                        <Text style={{ fontSize: 13, color: '#1E293B', fontWeight: '500' }}>
                          {(() => {
                            try {
                              const rawVal = previewPost?.preferred_schedule_at || previewPost?.rawPost?.preferred_schedule_at;
                              const d = new Date(rawVal);
                              if (isNaN(d.getTime())) return String(rawVal);
                              const datePart = `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
                              let hours = d.getHours();
                              const ampm = hours >= 12 ? 'PM' : 'AM';
                              hours = hours % 12;
                              hours = hours ? hours : 12;
                              const minutes = d.getMinutes().toString().padStart(2, '0');
                              return `${datePart} • ${hours}:${minutes} ${ampm}`;
                            } catch {
                              return '';
                            }
                          })()}
                        </Text>
                      </View>
                    )}

                    {/* Platforms */}
                    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                      <Text style={{ fontSize: 13, color: '#64748B', width: 110, fontWeight: '500' }}>Platforms</Text>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        {previewPost?.platforms?.some((pl: string) => ['facebook', 'fb'].includes(String(pl).toLowerCase())) && (
                          <TouchableOpacity
                            activeOpacity={0.7}
                            onPress={() => setPreviewPlatformTab('facebook')}
                            style={{
                              padding: 2,
                              borderRadius: 4,
                              borderWidth: previewPlatformTab === 'facebook' ? 1.5 : 0,
                              borderColor: '#1877F2',
                            }}
                          >
                            <Ionicons name="logo-facebook" size={20} color="#1877F2" />
                          </TouchableOpacity>
                        )}
                        {previewPost?.platforms?.some((pl: string) => ['instagram', 'ig'].includes(String(pl).toLowerCase())) && (
                          <TouchableOpacity
                            activeOpacity={0.7}
                            onPress={() => setPreviewPlatformTab('instagram')}
                            style={{
                              padding: 2,
                              borderRadius: 4,
                              borderWidth: previewPlatformTab === 'instagram' ? 1.5 : 0,
                              borderColor: '#E1306C',
                            }}
                          >
                            <Ionicons name="logo-instagram" size={20} color="#E1306C" />
                          </TouchableOpacity>
                        )}
                        {previewPost?.platforms?.some((pl: string) => ['website', 'portal', 'wordpress', 'wp'].includes(String(pl).toLowerCase())) && (
                          <TouchableOpacity
                            activeOpacity={0.7}
                            onPress={() => setPreviewPlatformTab('wordpress')}
                            style={{
                              padding: 2,
                              borderRadius: 4,
                              borderWidth: previewPlatformTab === 'wordpress' ? 1.5 : 0,
                              borderColor: '#2563EB',
                            }}
                          >
                            <Ionicons name="globe-outline" size={20} color="#2563EB" />
                          </TouchableOpacity>
                        )}
                      </View>
                    </View>

                    {/* Status */}
                    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                      <Text style={{ fontSize: 13, color: '#64748B', width: 110, fontWeight: '500' }}>Status</Text>
                      <View style={{
                        backgroundColor: statusBadgeStyle(previewPost?.rawStatus).backgroundColor,
                        paddingHorizontal: 12,
                        paddingVertical: 3,
                        borderRadius: 6,
                      }}>
                        <Text style={{ fontSize: 12, fontWeight: '700', color: statusBadgeStyle(previewPost?.rawStatus).color }}>
                          {previewPost?.status || 'Published'}
                        </Text>
                      </View>
                    </View>

                    {/* Platform Publishing Breakdown (shown when partially_published or publish_failed) */}
                    {(['partially_published', 'publish_failed'].includes(previewPost?.rawStatus)) && (() => {
                      const recs = previewPost?.rawPost?.publishing_records ?? [];
                      if (!Array.isArray(recs) || recs.length === 0) return null;
                      return (
                        <View style={{ marginTop: 8, padding: 12, borderRadius: 8, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0' }}>
                          <Text style={{ fontSize: 11, fontWeight: '700', color: '#475569', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8 }}>Platform Status</Text>
                          <View style={{ gap: 6 }}>
                            {recs.map((rec: any) => {
                              const isPub = rec.status === 'published';
                              const isFail = rec.status === 'failed';
                              const pName = String(rec.platform || '').charAt(0).toUpperCase() + String(rec.platform || '').slice(1);
                              return (
                                <View key={rec.id ?? rec.platform} style={{ gap: 2 }}>
                                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                      <Ionicons
                                        name={isPub ? 'checkmark-circle' : (isFail ? 'close-circle' : 'time-outline')}
                                        size={14}
                                        color={isPub ? '#16A34A' : (isFail ? '#DC2626' : '#2563EB')}
                                      />
                                      <Text style={{ fontSize: 13, fontWeight: '600', color: '#0F172A' }}>{pName}</Text>
                                    </View>
                                    <View style={{
                                      paddingHorizontal: 8,
                                      paddingVertical: 2,
                                      borderRadius: 4,
                                      backgroundColor: isPub ? '#DCFCE7' : (isFail ? '#FEE2E2' : '#DBEAFE'),
                                    }}>
                                      <Text style={{ fontSize: 10, fontWeight: '700', color: isPub ? '#16A34A' : (isFail ? '#DC2626' : '#2563EB') }}>
                                        {isPub ? 'Published' : (isFail ? 'Failed' : 'Processing')}
                                      </Text>
                                    </View>
                                  </View>
                                  {isFail && Boolean(rec.error_message) && (
                                    <Text style={{ fontSize: 11, color: '#DC2626', marginLeft: 20 }}>{rec.error_message}</Text>
                                  )}
                                </View>
                              );
                            })}
                          </View>
                        </View>
                      );
                    })()}
                  </View>

                  {/* ── Approval Timeline ── */}
                  <View style={{ marginTop: 8 }}>
                    <Text style={{ fontSize: 16, fontWeight: '800', color: '#0F172A', marginBottom: 14 }}>
                      Approval Timeline
                    </Text>

                    {(() => {
                      const isDirectImc = String(previewPost?.routing_type || previewPost?.rawPost?.routing_type || '').toLowerCase() === 'direct_imc';

                      const standardStages = isDirectImc
                        ? [
                            { key: 'imc_qa', label: 'Integrated Marketing Communications' },
                          ]
                        : [
                            { key: 'office_head', label: 'Department Head' },
                            { key: 'vice_president', label: 'Vice President' },
                            { key: 'imc_qa', label: 'Integrated Marketing Communications' },
                          ];

                      const workflows = previewPost?.rawPost?.approval_workflows || [];

                      const timelineData = standardStages.map((stage) => {
                        const found = workflows.find((w: any) =>
                          (w.stage || '').toLowerCase().includes(stage.key) ||
                          (w.stage_label || '').toLowerCase().includes(stage.label.toLowerCase())
                        );

                        const isApproved = found
                          ? (found.action === 'approved' || found.action === 'published')
                          : (['published', 'approved', 'scheduled', 'publishing'].includes(previewPost?.rawStatus));
                        const isRejected = found ? (found.action === 'rejected' || found.action === 'returned' || found.action === 'returned_for_revision') : false;

                        // Dynamic approver from database; fallback only if no approver record exists
                        const isBypassed = Boolean(found?.remarks && found.remarks.toLowerCase().includes('bypassed'));
                        const approverName = isBypassed
                          ? `${found?.approver?.full_name || 'Admin'} (Bypassed)`
                          : (found?.approver?.full_name || (isApproved ? 'Assigned Approver' : 'Awaiting Review'));
                        const actionDate = found?.acted_at
                          ? new Date(found.acted_at).toLocaleDateString()
                          : (isApproved && previewPost?.requestedOn ? previewPost.requestedOn : '—');
                        const statusLabel = isBypassed ? 'Bypassed' : (isApproved ? 'Approved' : isRejected ? 'Rejected' : 'Pending');

                        return {
                          label: stage.label,
                          approverName,
                          actionDate,
                          isApproved,
                          isRejected,
                          statusLabel,
                        };
                      });

                      return (
                        <View style={{ gap: 14 }}>
                          {timelineData.map((item, idx) => (
                            <View key={idx} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                                {/* Soft Green Circle Badge with Checkmark */}
                                <View style={{
                                  width: 28,
                                  height: 28,
                                  borderRadius: 14,
                                  backgroundColor: item.isApproved ? '#DCFCE7' : item.isRejected ? '#FEE2E2' : '#F1F5F9',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                }}>
                                  <Ionicons
                                    name={item.isApproved ? 'checkmark' : item.isRejected ? 'close' : 'time-outline'}
                                    size={15}
                                    color={item.isApproved ? '#16A34A' : item.isRejected ? '#DC2626' : '#94A3B8'}
                                  />
                                </View>
                                <View>
                                  <Text style={{ fontSize: 13, fontWeight: '700', color: '#0F172A' }}>{item.label}</Text>
                                  <Text style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>
                                    {item.approverName} • {item.actionDate}
                                  </Text>
                                </View>
                              </View>

                              {/* Approved Pill Badge */}
                              <View style={{
                                backgroundColor: item.isApproved ? '#DCFCE7' : item.isRejected ? '#FEE2E2' : '#F1F5F9',
                                paddingHorizontal: 10,
                                paddingVertical: 3,
                                borderRadius: 6,
                              }}>
                                <Text style={{
                                  fontSize: 11,
                                  fontWeight: '700',
                                  color: item.isApproved ? '#16A34A' : item.isRejected ? '#DC2626' : '#64748B',
                                }}>
                                  {item.statusLabel}
                                </Text>
                              </View>
                            </View>
                          ))}
                        </View>
                      );
                    })()}
                  </View>
                </View>
              </View>
            </ScrollView>

            {/* Footer Buttons */}
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 12, marginTop: 20, paddingTop: 16, borderTopWidth: 1, borderTopColor: '#f3f4f6' }}>
              <TouchableOpacity onPress={() => setPreviewPost(null)} style={{ paddingHorizontal: 18, paddingVertical: 9, borderRadius: 8, borderWidth: 1, borderColor: '#e5e7eb', backgroundColor: '#FFFFFF' }}>
                <Text style={{ fontSize: 13, fontWeight: '600', color: Colors.textPrimary }}>Close</Text>
              </TouchableOpacity>

              {/* When post is still pending approvers, provide Admin Bypass & Post button */}
              {!canPublishStatus(previewPost?.rawStatus) && !['published', 'publishing'].includes(previewPost?.rawStatus) && (
                <TouchableOpacity
                  disabled={bypassingPostId === previewPost?.id || publishingPostId === previewPost?.id}
                  onPress={() => handleBypassPublish(previewPost.id)}
                  style={{
                    paddingHorizontal: 18,
                    paddingVertical: 9,
                    borderRadius: 8,
                    backgroundColor: '#7C3AED',
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    opacity: (bypassingPostId === previewPost?.id || publishingPostId === previewPost?.id) ? 0.6 : 1,
                    shadowColor: '#7C3AED',
                    shadowOffset: { width: 0, height: 2 },
                    shadowOpacity: 0.25,
                    shadowRadius: 4,
                    elevation: 3,
                  }}
                >
                  <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF' }}>
                    {(bypassingPostId === previewPost?.id || publishingPostId === previewPost?.id) ? 'Posting...' : 'Bypass & Post'}
                  </Text>
                </TouchableOpacity>
              )}

              {/* Only show Push to Social Media if stuck in publishing or if a published post still has unpublished target platforms */}
              {(() => {
                const status = previewPost?.rawStatus;
                if (status !== 'publishing' && status !== 'published') return false;
                if (status === 'publishing') return true;
                const records: any[] = Array.isArray(previewPost?.rawPost?.publishing_records)
                  ? previewPost.rawPost.publishing_records
                  : [];
                if (records.length === 0) return false;
                const normalizePlat = (p: string) => {
                  const s = String(p || '').trim().toLowerCase();
                  if (s === 'fb') return 'facebook';
                  if (s === 'ig') return 'instagram';
                  if (['website', 'web', 'portal', 'wp', 'wordpress'].includes(s)) return 'wordpress';
                  return s;
                };
                const targets = Array.from(new Set((previewPost?.platforms || []).map(normalizePlat).filter(Boolean)));
                if (targets.length === 0) return false;
                const publishedPlats = new Set(
                  records
                    .filter((r: any) => String(r?.status || '').toLowerCase() === 'published')
                    .map((r: any) => normalizePlat(r?.platform))
                );
                return targets.some((t) => !publishedPlats.has(t));
              })() && (
                <TouchableOpacity
                  disabled={publishingPostId === previewPost?.id}
                  onPress={() => handlePublish(previewPost.id)}
                  style={{
                    paddingHorizontal: 18,
                    paddingVertical: 9,
                    borderRadius: 8,
                    backgroundColor: '#2563EB',
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 8,
                    opacity: publishingPostId === previewPost?.id ? 0.6 : 1,
                    shadowColor: '#2563EB',
                    shadowOffset: { width: 0, height: 2 },
                    shadowOpacity: 0.25,
                    shadowRadius: 4,
                    elevation: 3,
                  }}
                >
                  <Ionicons name="share-social-outline" size={15} color="#FFFFFF" />
                  <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF' }}>
                    {publishingPostId === previewPost?.id ? 'Publishing...' : 'Push to Social Media'}
                  </Text>
                </TouchableOpacity>
              )}

              {canPublishStatus(previewPost?.rawStatus) && (
                <TouchableOpacity
                  disabled={publishingPostId === previewPost?.id}
                  onPress={() => handlePublish(previewPost.id)}
                  style={{
                    paddingHorizontal: 18,
                    paddingVertical: 9,
                    borderRadius: 8,
                    backgroundColor: ['publish_failed', 'partially_published'].includes(previewPost?.rawStatus) ? (previewPost?.rawStatus === 'partially_published' ? '#D97706' : '#DC2626') : '#16A34A',
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 8,
                    opacity: publishingPostId === previewPost?.id ? 0.6 : 1,
                  }}
                >
                  <Ionicons name={['publish_failed', 'partially_published'].includes(previewPost?.rawStatus) ? "refresh-outline" : "send-outline"} size={15} color="#FFFFFF" />
                  <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF' }}>
                    {publishingPostId === previewPost?.id ? 'Publishing...' : (['publish_failed', 'partially_published'].includes(previewPost?.rawStatus) ? 'Retry' : 'Publish')}
                  </Text>
                </TouchableOpacity>
              )}
            </View>

          </View>
        </View>
      </Modal>

      {/* Full Screen Image Modal */}
      {fullScreenImage && (
        <Modal
          animationType="fade"
          transparent={true}
          visible={true}
          onRequestClose={() => setFullScreenImage(null)}
        >
          <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.9)', justifyContent: 'center', alignItems: 'center' }}>
            <TouchableOpacity
              style={{ position: 'absolute', top: 40, right: 30, zIndex: 10, padding: 10 }}
              onPress={() => setFullScreenImage(null)}
            >
              <Ionicons name="close" size={32} color="#FFFFFF" />
            </TouchableOpacity>
            <Image
              source={{ uri: fullScreenImage }}
              style={{ width: '90%', height: '90%' }}
              resizeMode="contain"
            />
          </View>
        </Modal>
      )}
    </DashboardShell>
  );
}

const styles = StyleSheet.create({
  titleSection: { gap: 6 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  itAdminBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#0F172A', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 20 },
  itAdminBadgeText: { fontSize: 10, fontWeight: '700', color: '#fff', letterSpacing: 1 },
  mainTitle: { fontSize: FontSize.xxl, fontWeight: FontWeight.extraBold, color: Colors.textPrimary },
  subTitle: { fontSize: FontSize.sm, color: Colors.textSecondary },

  // Flow card
  flowCard: { padding: Spacing.md },
  flowRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 12 },
  flowStepWrapper: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  flowStep: { backgroundColor: '#EFF6FF', borderRadius: 20, paddingHorizontal: 12, paddingVertical: 5, borderWidth: 1, borderColor: '#BFDBFE' },
  flowStepFinal: { backgroundColor: '#0F172A', borderColor: '#0F172A' },
  flowStepText: { fontSize: FontSize.xs, fontWeight: FontWeight.semiBold, color: '#1E40AF' },
  flowStepTextFinal: { color: '#fff' },

  // Stats
  statsGrid: { gap: Spacing.md },
  statsGridRow: { flexDirection: 'column' },
  statsGridColumn: { flexDirection: 'column' },
  statsRow: { flexDirection: 'row', gap: Spacing.md, flexWrap: 'wrap' },
  statCard: { flex: 1, minWidth: 180, padding: Spacing.md },
  statCardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: Spacing.sm },
  statIconContainer: { width: 40, height: 40, borderRadius: 10, justifyContent: 'center', alignItems: 'center' },
  statBadge: { borderRadius: 12, paddingHorizontal: 8, paddingVertical: 3 },
  statBadgeText: { fontSize: FontSize.xs, fontWeight: FontWeight.semiBold },
  statCardContent: { gap: 4 },
  statLabel: { fontSize: FontSize.xs, fontWeight: FontWeight.semiBold, color: Colors.textSecondary, letterSpacing: 0.5 },
  statValue: { fontSize: FontSize.xxl, fontWeight: FontWeight.extraBold, color: Colors.textPrimary },

  // Bottom Section
  bottomSection: { gap: Spacing.md },
  rowLayout: { flexDirection: 'row' },
  columnLayout: { flexDirection: 'column' },
  splitLayout: { gap: Spacing.md },
  table: {
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 4,
    overflow: 'hidden',
    paddingHorizontal: 12,
  },
  activityCard: { flex: 2, padding: Spacing.md },
  distributionCard: { flex: 1, padding: Spacing.md },
  sectionHeader: { fontSize: FontSize.md, fontWeight: FontWeight.bold, color: Colors.textPrimary, marginBottom: 12 },

  activityList: { gap: Spacing.sm },
  activityItem: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 10, paddingLeft: 12, borderLeftWidth: 3, borderRadius: 4, backgroundColor: Colors.surfaceSecondary },
  activityLeft: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 },
  initialsCircle: { width: 36, height: 36, borderRadius: 18, justifyContent: 'center', alignItems: 'center' },
  initialsText: { fontSize: FontSize.sm, fontWeight: FontWeight.bold },
  activityDetails: { flex: 1, gap: 2 },
  activityText: { fontSize: FontSize.sm, color: Colors.textPrimary },
  activityMeta: { fontSize: FontSize.xs, color: Colors.textMuted },
  boldText: { fontWeight: FontWeight.bold },

  platformList: { gap: Spacing.md },
  platformItem: { gap: 6 },
  platformInfo: { flexDirection: 'row', justifyContent: 'space-between' },
  platformName: { fontSize: FontSize.sm, color: Colors.textPrimary },
  platformPercentage: { fontSize: FontSize.sm, fontWeight: FontWeight.bold, color: Colors.textPrimary },
  progressBarBg: { height: 8, backgroundColor: Colors.background, borderRadius: 4, overflow: 'hidden' },
  progressBarFill: { height: 8, borderRadius: 4 },

  // Analytics
  analyticsPage: { gap: 24 },
  analyticsHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, position: 'relative', zIndex: 500 },
  analyticsHeaderStacked: { flexDirection: 'column' },
  analyticsAccentBar: { width: 4, height: 26, borderRadius: 2, backgroundColor: '#7C3AED', marginRight: 12, marginTop: 2 },
  analyticsTitle: { fontSize: 24, fontWeight: '900', color: Colors.textPrimary },
  analyticsSubtitle: { fontSize: 13, color: Colors.textSecondary, marginTop: 4 },
  analyticsHeaderActions: { flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap', position: 'relative', zIndex: 600 },
  analyticsPeriodDropdownContainer: { position: 'relative', zIndex: 1000 },
  analyticsPeriodDropdown: {
    position: 'absolute',
    top: 46,
    right: 0,
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 8,
    paddingVertical: 4,
    minWidth: 160,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 12,
    elevation: 20,
    zIndex: 99999,
  },
  analyticsPeriodItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  analyticsPeriodItemActive: { backgroundColor: '#F3E8FF' },
  analyticsPeriodItemText: { fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
  analyticsPeriodItemTextActive: { fontWeight: '700', color: '#7C3AED' },
  analyticsPeriodButton: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 40, paddingHorizontal: 16, backgroundColor: Colors.surface, borderWidth: 1, borderColor: '#ECECF2', borderRadius: 10 },
  analyticsPeriodButtonText: { fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
  analyticsExportButton: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 40, paddingHorizontal: 16, backgroundColor: Colors.surface, borderWidth: 1, borderColor: '#ECECF2', borderRadius: 10 },
  analyticsExportButtonText: { fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
  analyticsStatsGrid: { flexDirection: 'row', gap: 16 },
  analyticsStack: { flexDirection: 'column' },
  analyticsKpiCard: { flex: 1, minWidth: 0, width: '100%', padding: 18, backgroundColor: Colors.surface, borderRadius: 14, borderWidth: 1, borderColor: '#ECECF2', shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.04, shadowRadius: 12, elevation: 2 },
  analyticsKpiTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 },
  analyticsKpiMainRow: { flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1, minWidth: 0 },
  analyticsKpiIconSquircle: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  analyticsKpiValueGroup: { gap: 2 },
  analyticsKpiLabel: { fontSize: 12, fontWeight: '600', color: Colors.textSecondary },
  analyticsKpiNumber: { fontSize: 26, lineHeight: 30, fontWeight: '800', color: Colors.textPrimary },
  analyticsTrendBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 20 },
  analyticsTrendBadgeText: { fontSize: 12, fontWeight: '700' },
  analyticsTrendGreen: { backgroundColor: '#DCFCE7' },
  analyticsTrendGreenText: { color: '#16A34A' },
  analyticsTrendRed: { backgroundColor: '#FEE2E2' },
  analyticsTrendRedText: { color: '#EF4444' },
  analyticsTrendOrange: { backgroundColor: '#FFEDD5' },
  analyticsTrendOrangeText: { color: '#EA580C' },
  analyticsKpiFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 14 },
  analyticsKpiSubtext: { fontSize: 12, color: '#94A3B8' },
  analyticsKpiCompare: { fontSize: 12, color: '#94A3B8' },
  analyticsMainGrid: { flexDirection: 'row', gap: 20 },
  analyticsChartCard: { minWidth: 0, padding: 22, backgroundColor: Colors.surface, borderRadius: 14, borderWidth: 1, borderColor: '#ECECF2', shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.04, shadowRadius: 12, elevation: 2 },
  analyticsDepartmentCard: { minWidth: 0, width: '100%', padding: 22, backgroundColor: Colors.surface, borderRadius: 14, borderWidth: 1, borderColor: '#ECECF2', shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.04, shadowRadius: 12, elevation: 2 },
  analyticsSectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 18 },
  analyticsCardAccentBar: { width: 3.5, height: 18, borderRadius: 2, backgroundColor: '#7C3AED', marginRight: 10, marginTop: 2 },
  analyticsCardTitle: { fontSize: 17, fontWeight: '800', color: Colors.textPrimary },
  analyticsCardSubtitle: { fontSize: 12, color: Colors.textSecondary, marginTop: 3 },
  analyticsVolumePill: { backgroundColor: '#EDE9FE', borderRadius: 20, paddingHorizontal: 12, paddingVertical: 5 },
  analyticsVolumePillText: { fontSize: 12, fontWeight: '700', color: '#6D28D9' },
  analyticsSplineContainer: { width: '100%', height: 240, marginTop: 4 },
  analyticsSplineLegend: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 24, marginTop: 16 },
  analyticsLegendItem: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  analyticsLegendSolidDot: { width: 14, height: 3, borderRadius: 1.5, backgroundColor: '#7C3AED' },
  analyticsLegendDashedLine: { width: 18, height: 2, borderRadius: 1, backgroundColor: '#38BDF8' },
  analyticsLegendText: { fontSize: 12, color: Colors.textSecondary, fontWeight: '500' },
  analyticsDeptRowsContainer: { gap: 16, marginTop: 8 },
  analyticsDeptRow: { gap: 6 },
  analyticsDeptTitleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  analyticsDeptTitle: { flex: 1, fontSize: 13, fontWeight: '700', color: Colors.textPrimary, marginRight: 8 },
  analyticsDeptPercent: { fontSize: 13, fontWeight: '800', color: Colors.textPrimary },
  analyticsDeptTrack: { height: 8, borderRadius: 4, backgroundColor: Colors.surfaceSecondary, overflow: 'hidden' },
  analyticsDeptFill: { height: '100%', borderRadius: 4 },
  analyticsDeptCountText: { fontSize: 11, color: '#94A3B8' },
  analyticsViewAllDeptsRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8, marginTop: 20 },
  analyticsViewAllDeptsText: { fontSize: 13, fontWeight: '700', color: '#7C3AED' },
  analyticsViewAllCircle: { width: 26, height: 26, borderRadius: 13, backgroundColor: '#EDE9FE', alignItems: 'center', justifyContent: 'center' },
  allDeptsModalOverlay: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.45)', justifyContent: 'center', alignItems: 'center', padding: 20 },
  allDeptsModalCard: { width: '100%', maxWidth: 580, maxHeight: '85%', backgroundColor: Colors.surface, borderRadius: 16, borderWidth: 1, borderColor: '#ECECF2', padding: 24, shadowColor: '#000', shadowOffset: { width: 0, height: 12 }, shadowOpacity: 0.14, shadowRadius: 28, elevation: 12 },
  allDeptsModalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 16 },
  allDeptsCountBadge: { backgroundColor: '#EDE9FE', borderRadius: 20, paddingHorizontal: 11, paddingVertical: 5 },
  allDeptsCountBadgeText: { fontSize: 12, fontWeight: '700', color: '#6D28D9' },
  allDeptsCloseIconBtn: { width: 32, height: 32, borderRadius: 16, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', alignItems: 'center', justifyContent: 'center' },
  allDeptsSearchBox: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 10, paddingHorizontal: 12, height: 40, marginBottom: 16 },
  allDeptsSearchInput: { flex: 1, fontSize: 13, color: Colors.textPrimary, paddingVertical: 0, ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}) },
  allDeptsScrollList: { maxHeight: 420 },
  allDeptsScrollContent: { gap: 16, paddingBottom: 6, paddingRight: 4 },
  allDeptsEmptyState: { alignItems: 'center', justifyContent: 'center', paddingVertical: 36, gap: 10 },
  allDeptsEmptyText: { fontSize: 13, color: '#94A3B8', textAlign: 'center' },
  allDeptsModalFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 18, paddingTop: 16, borderTopWidth: 1, borderTopColor: '#ECECF2' },
  allDeptsFooterTotalText: { fontSize: 12.5, color: Colors.textSecondary },
  allDeptsFooterTotalStrong: { fontWeight: '800', color: Colors.textPrimary },
  allDeptsCloseFooterBtn: { backgroundColor: '#7C3AED', borderRadius: 8, paddingHorizontal: 18, paddingVertical: 9, alignItems: 'center', justifyContent: 'center' },
  allDeptsCloseFooterBtnText: { fontSize: 13, fontWeight: '700', color: '#FFFFFF' },
  analyticsBottomGrid: { flexDirection: 'row', gap: 20 },
  analyticsPlatformCard: { minWidth: 0, width: '100%', padding: 22, backgroundColor: Colors.surface, borderRadius: 14, borderWidth: 1, borderColor: '#ECECF2', shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.04, shadowRadius: 12, elevation: 2 },
  analyticsPlatformCardsRow: { flexDirection: 'row', gap: 14, marginTop: 10 },
  analyticsPlatformMiniCard: { flex: 1, minWidth: 0, borderWidth: 1, borderColor: '#ECECF2', backgroundColor: Colors.surface, borderRadius: 12, padding: 14 },
  analyticsPlatformMiniHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  analyticsPlatformIconCircle: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  analyticsPlatformMiniTitle: { fontSize: 13, fontWeight: '700', color: Colors.textPrimary },
  analyticsPlatformMiniPct: { fontSize: 14, fontWeight: '800', color: Colors.textPrimary },
  analyticsPlatformMiniBody: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' },
  analyticsPlatformCountNumber: { fontSize: 24, lineHeight: 28, fontWeight: '900' },
  analyticsPlatformCountLabel: { fontSize: 11, fontWeight: '600', color: '#94A3B8' },
  analyticsPlatformSublabel: { fontSize: 11, color: '#94A3B8', marginTop: 4 },
  analyticsStatusCard: { minWidth: 0, width: '100%', padding: 22, backgroundColor: Colors.surface, borderRadius: 14, borderWidth: 1, borderColor: '#ECECF2', shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.04, shadowRadius: 12, elevation: 2 },
  analyticsStatusCardContent: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', gap: 16, marginTop: 10 },
  analyticsDonutChartWrapper: { width: 130, height: 130, alignItems: 'center', justifyContent: 'center' },
  analyticsStatusLegendColumn: { flex: 1, gap: 10, minWidth: 0 },
  analyticsStatusLegendRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  analyticsStatusLegendDot: { width: 8, height: 8, borderRadius: 4 },
  analyticsStatusLegendLabel: { fontSize: 12, color: Colors.textSecondary, flex: 1 },
  analyticsStatusLegendCount: { fontSize: 12, fontWeight: '800', color: Colors.textPrimary },

  // Platform integrations
  tokensPage: { gap: 18 },
  tokensHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' },
  tokensHeaderMobile: { flexDirection: 'column', alignItems: 'flex-start', gap: 10 },
  tokensTitle: { fontSize: 26, fontWeight: '900', color: Colors.textPrimary },
  tokensTitleMobile: { fontSize: 21 },
  tokensSubtitle: { fontSize: 13, color: Colors.textSecondary, marginTop: 5, lineHeight: 18 },
  tokensUpdatedBadge: { flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: '#F3E8FF', borderWidth: 1, borderColor: '#E9D5FF', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 },
  tokensUpdatedText: { fontSize: 11, fontWeight: '700', color: '#5B21B6' },
  tokensSecurityBanner: { minHeight: 48, borderRadius: 8, backgroundColor: 'rgba(245, 240, 255, 0.92)', borderWidth: 1, borderColor: '#E9D5FF', paddingHorizontal: 16, paddingVertical: 13, flexDirection: 'row', alignItems: 'center', gap: 12 },
  tokensSecurityText: { flex: 1, fontSize: 13, fontWeight: '700', color: '#5B21B6' },
  tokensMetaCard: { padding: 16, backgroundColor: Colors.surface, borderRadius: 8, borderWidth: 1, borderColor: Colors.border, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 18, flexWrap: 'wrap', shadowColor: '#000', shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.06, shadowRadius: 14, elevation: 3 },
  tokensMetaCardMobile: { flexDirection: 'column', alignItems: 'stretch', gap: 14, padding: 14 },
  tokensMetaContent: { flex: 1, minWidth: 260, flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  tokensMetaContentMobile: { flex: 0, minWidth: 0, width: '100%' },
  tokensMetaIcon: { width: 34, height: 34, borderRadius: 8, backgroundColor: '#F3E8FF', alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  tokensMetaTitle: { fontSize: 13, fontWeight: '900', color: Colors.textPrimary },
  tokensMetaText: { fontSize: 12, color: Colors.textSecondary, lineHeight: 18, marginTop: 4 },
  tokensMetaActions: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  tokensMetaActionsMobile: { flexDirection: 'column', width: '100%', alignItems: 'stretch', gap: 10 },
  tokensFullWidthButton: { width: '100%', minHeight: 42, justifyContent: 'center' },
  tokensPrimaryButton: { minHeight: 40, borderRadius: 7, paddingHorizontal: 15, backgroundColor: '#5B0FB8', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  tokensPrimaryButtonText: { fontSize: 12, fontWeight: '900', color: '#FFFFFF', flexShrink: 1 },
  tokensSecondaryButton: { minHeight: 40, borderRadius: 7, paddingHorizontal: 14, backgroundColor: '#F5F3FF', borderWidth: 1, borderColor: '#DDD6FE', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  tokensSecondaryButtonText: { fontSize: 12, fontWeight: '900', color: '#5B21B6', flexShrink: 1 },
  tokensButtonDisabled: { opacity: 0.6 },
  tokensIntegrationCard: { padding: 0, backgroundColor: Colors.surface, borderRadius: 8, borderWidth: 1, borderColor: Colors.border, flexDirection: 'row', overflow: 'hidden', shadowColor: '#000', shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.07, shadowRadius: 16, elevation: 3 },
  tokensIntegrationCardMobile: { flexDirection: 'column' },
  tokensPlatformIntro: { width: 360, padding: 24, borderRightWidth: 1, borderRightColor: Colors.border, flexDirection: 'row', alignItems: 'flex-start', gap: 14 },
  tokensPlatformIntroMobile: { width: '100%', borderRightWidth: 0, borderBottomWidth: 1, borderBottomColor: Colors.border, padding: 16 },
  tokensPlatformIcon: { width: 42, height: 42, borderRadius: 10, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  tokensPlatformName: { fontSize: 17, fontWeight: '900', color: Colors.textPrimary, marginTop: 3 },
  tokensPlatformDescription: { fontSize: 12, color: Colors.textSecondary, lineHeight: 18, marginTop: 10 },
  tokensConnectionBadge: { alignSelf: 'flex-start', marginTop: 14, borderRadius: 999, backgroundColor: '#FEF3C7', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 6 },
  tokensConnectionBadgeConnected: { backgroundColor: '#DCFCE7' },
  tokensConnectionDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#F59E0B' },
  tokensConnectionDotConnected: { backgroundColor: '#16A34A' },
  tokensConnectionText: { fontSize: 11, fontWeight: '900', color: '#EA580C' },
  tokensConnectionTextConnected: { color: '#15803D' },
  tokensFormPanel: { flex: 1, padding: 24, justifyContent: 'space-between', gap: 18 },
  tokensFieldGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 18 },
  tokensFieldGridMobile: { flexDirection: 'column' },
  tokensField: { flex: 1, minWidth: 280, gap: 7 },
  tokensLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  tokensFieldLabel: { fontSize: 12, fontWeight: '800', color: Colors.textPrimary },
  tokensInputWrap: { minHeight: 40, borderWidth: 1, borderColor: Colors.border, borderRadius: 7, backgroundColor: Colors.surface, flexDirection: 'row', alignItems: 'center', overflow: 'hidden' },
  tokensInput: { flex: 1, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13, color: Colors.textPrimary, outlineStyle: 'none' } as any,
  tokensEyeButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  tokensFieldHint: { fontSize: 11, color: '#94A3B8' },
  tokensCardActions: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  tokensCardActionsMobile: { flexDirection: 'column', width: '100%', alignItems: 'stretch', gap: 10 },
  tokensSaveButton: { minHeight: 40, borderRadius: 7, paddingHorizontal: 16, backgroundColor: '#5B0FB8', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  tokensSaveButtonText: { fontSize: 12, fontWeight: '900', color: '#FFFFFF' },
  tokensClearButton: { minHeight: 40, minWidth: 82, borderRadius: 7, paddingHorizontal: 14, backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border, alignItems: 'center', justifyContent: 'center' },
  tokensClearButtonText: { fontSize: 12, fontWeight: '800', color: Colors.textSecondary },

  // Email settings
  emailPage: { gap: 26 },
  emailHeroCard: { padding: 24, minHeight: 92, backgroundColor: Colors.surface, borderRadius: 8, borderWidth: 1, borderColor: Colors.border, flexDirection: 'row', alignItems: 'center', gap: 18, shadowColor: '#000', shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.07, shadowRadius: 16, elevation: 3 },
  emailHeroIcon: { width: 50, height: 50, borderRadius: 10, backgroundColor: '#EEF2FF', alignItems: 'center', justifyContent: 'center' },
  emailHeroTitle: { fontSize: 19, fontWeight: '900', color: Colors.textPrimary },
  emailHeroSubtitle: { fontSize: 14, color: Colors.textSecondary, marginTop: 6 },
  emailLayout: { flexDirection: 'row', gap: 26, alignItems: 'flex-start' },
  emailLayoutStacked: { flexDirection: 'column' },
  emailSmtpCard: { flex: 1.45, minWidth: 520, padding: 26, backgroundColor: Colors.surface, borderRadius: 8, borderWidth: 1, borderColor: Colors.border, shadowColor: '#000', shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.07, shadowRadius: 16, elevation: 3 },
  emailSmtpCardMobile: { minWidth: 0, width: '100%' },
  emailSideColumn: { flex: 1, minWidth: 360, gap: 26, alignSelf: 'stretch' },
  emailSideColumnMobile: { minWidth: 0, width: '100%' },
  emailSenderCard: { padding: 26, backgroundColor: Colors.surface, borderRadius: 8, borderWidth: 1, borderColor: Colors.border, gap: 20, shadowColor: '#000', shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.07, shadowRadius: 16, elevation: 3 },
  emailCardTitle: { fontSize: 19, fontWeight: '900', color: Colors.textPrimary },
  emailCardSubtitle: { fontSize: 13, color: Colors.textSecondary, lineHeight: 20, marginTop: 10, marginBottom: 24 },
  emailLinkText: { color: '#4F46E5', fontWeight: '800' },
  emailTwoColumnRow: { flexDirection: 'row', gap: 18, marginBottom: 24 },
  emailColumnRow: { flexDirection: 'column' },
  emailField: { flex: 1, minWidth: 0 },
  emailFieldLabel: { fontSize: 13, fontWeight: '800', color: Colors.textPrimary, marginBottom: 9 },
  emailInputWrap: { minHeight: 48, borderRadius: 8, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.surface, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 },
  emailInput: { flex: 1, paddingVertical: 12, fontSize: 14, color: Colors.textPrimary, outlineStyle: 'none' } as any,
  emailEyeButton: { width: 34, height: 34, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  emailEncryptionRow: { flexDirection: 'row', alignItems: 'center', gap: 14, flexWrap: 'wrap', marginBottom: 20 },
  emailEncryptionOption: { minHeight: 42, minWidth: 88, borderRadius: 8, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.surface, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, paddingHorizontal: 16 },
  emailEncryptionOptionActive: { borderColor: '#4F46E5', backgroundColor: Colors.surface },
  emailRadio: { width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: '#CBD5E1', alignItems: 'center', justifyContent: 'center' },
  emailRadioActive: { borderColor: '#4F46E5' },
  emailRadioInner: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#4F46E5' },
  emailEncryptionText: { fontSize: 13, fontWeight: '800', color: '#334155' },
  emailEncryptionTextActive: { color: '#4F46E5' },
  emailInfoBanner: { minHeight: 46, borderRadius: 8, backgroundColor: '#F2F0FF', flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, marginBottom: 24 },
  emailWarningBanner: { minHeight: 46, borderRadius: 8, backgroundColor: '#F2F0FF', flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 },
  emailInfoText: { flex: 1, fontSize: 13, fontWeight: '700', color: '#4F46E5', lineHeight: 18 },
  emailPasswordSetText: { color: '#059669', fontSize: 11, fontWeight: '800' },
  emailTestButton: { minHeight: 66, borderRadius: 8, borderWidth: 1.5, borderColor: '#4F46E5', backgroundColor: '#FFFFFF', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 14, paddingHorizontal: 18 },
  emailTestButtonText: { fontSize: 15, fontWeight: '900', color: '#4F46E5' },
  emailTestButtonSubtext: { fontSize: 12, color: '#818CF8', marginTop: 2 },
  emailSaveButton: { minHeight: 66, borderRadius: 8, backgroundColor: '#4F46E5', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 14, paddingHorizontal: 18, shadowColor: '#4F46E5', shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.24, shadowRadius: 14, elevation: 4 },
  emailSaveButtonText: { fontSize: 15, fontWeight: '900', color: '#FFFFFF' },
  emailSaveButtonSubtext: { fontSize: 12, color: '#C7D2FE', marginTop: 2 },
  emailButtonDisabled: { opacity: 0.65 },

  // User management
  userTabContainer: { gap: Spacing.md },
  userCard: { padding: Spacing.md },
  userListHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 12 },
  searchInput: { borderWidth: 1, borderColor: Colors.border, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 6, fontSize: FontSize.sm, width: '100%', maxWidth: 220, flexGrow: 1 },
  formRow: { gap: Spacing.md, marginBottom: Spacing.md },
  formRowLayout: { flexDirection: 'row', flexWrap: 'wrap' },
  formColumnLayout: { flexDirection: 'column' },
  formField: { flex: 1, minWidth: 140, gap: 6, justifyContent: 'flex-end' },
  formLabel: { fontSize: FontSize.sm, fontWeight: FontWeight.semiBold, color: Colors.textSecondary },
  formInput: { borderWidth: 1, borderColor: Colors.border, borderRadius: 6, paddingHorizontal: 12, paddingVertical: 8, fontSize: FontSize.sm, backgroundColor: Colors.surface },
  fieldLabel: { fontSize: FontSize.xs, fontWeight: FontWeight.bold, color: Colors.textSecondary, marginBottom: 6 },
  input: { borderWidth: 1, borderColor: Colors.border, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: FontSize.sm, backgroundColor: Colors.surface },
  passwordInputWrapper: { flexDirection: 'row', borderWidth: 1, borderColor: Colors.border, borderRadius: 6, backgroundColor: Colors.surface, alignItems: 'center' },
  passwordInput: { flex: 1, paddingHorizontal: 12, paddingVertical: 8, fontSize: FontSize.sm },
  passwordToggle: { padding: 8 },
  createBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#0F172A', paddingHorizontal: 16, paddingVertical: 10, borderRadius: 8, alignSelf: 'flex-start' },
  createBtnText: { color: '#fff', fontSize: FontSize.sm, fontWeight: FontWeight.bold },

  userRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: Colors.border },
  userInfo: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 200 },
  userAvatar: { width: 36, height: 36, borderRadius: 18, justifyContent: 'center', alignItems: 'center' },
  userAvatarText: { fontSize: 12, fontWeight: FontWeight.bold },
  userEmail: { fontSize: FontSize.sm, fontWeight: FontWeight.semiBold, color: Colors.textPrimary },
  userMeta: { fontSize: FontSize.xs, color: Colors.textMuted },
  userActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  roleBadge: { borderRadius: 12, paddingHorizontal: 8, paddingVertical: 3 },
  roleBadgeText: { fontSize: 10, fontWeight: '700', letterSpacing: 0.5 },
  editBtn: { padding: 6, borderRadius: 6, backgroundColor: Colors.background },
  deleteBtn: { padding: 6, borderRadius: 6, backgroundColor: '#FEF2F2' },
  inlineEditRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  saveBtn: { backgroundColor: '#16A34A', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6 },
  saveBtnText: { color: '#fff', fontSize: 12, fontWeight: '600' },
  cancelBtn: { backgroundColor: Colors.background, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6 },
  cancelBtnText: { color: Colors.textSecondary, fontSize: 12 },

  // All posts
  postListHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 12 },
  statusFilterBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: Colors.border, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7 },
  statusFilterText: { fontSize: FontSize.sm, color: Colors.textPrimary },
  statusDropdown: { position: 'absolute', top: 38, right: 0, backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.border, borderRadius: 8, zIndex: 100, minWidth: 180, shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.1, shadowRadius: 12, elevation: 5 },
  statusDropdownItem: { paddingHorizontal: 14, paddingVertical: 10 },
  statusDropdownText: { fontSize: FontSize.sm, color: Colors.textPrimary },
  postRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: Colors.border, gap: 12 },
  postInfo: { flex: 1, minWidth: 200, gap: 4 },
  postTitle: { fontSize: FontSize.sm, fontWeight: FontWeight.bold, color: Colors.textPrimary },
  postMeta: { fontSize: FontSize.xs, color: Colors.textMuted },
  approvedMeta: { fontSize: FontSize.xs, color: Colors.success },
  platformTagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 4 },
  platformTag: { backgroundColor: '#EFF6FF', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
  platformTagText: { fontSize: 10, fontWeight: '600', color: '#2563EB' },
  postStatus: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingTop: 2 },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { fontSize: FontSize.xs, fontWeight: FontWeight.bold },

  // Publishing queue
  queueSubtitle: { fontSize: FontSize.sm, color: Colors.textSecondary, marginBottom: 16 },
  publishRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: Colors.border, gap: 12 },
  publishInfo: { flex: 1, gap: 4 },
  publishActions: { justifyContent: 'center' },
  publishBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#0F172A', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 },
  publishBtnText: { color: '#fff', fontSize: FontSize.sm, fontWeight: FontWeight.bold },
  publishedBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#DCFCE7', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 20 },
  publishedBadgeText: { fontSize: FontSize.xs, fontWeight: FontWeight.bold, color: '#16A34A' },

  // Policy
  policyNote: { fontSize: FontSize.sm, color: Colors.textSecondary, marginBottom: 16 },
  policySection: { marginBottom: 20 },
  policySectionTitle: { fontSize: FontSize.md, fontWeight: FontWeight.bold, color: Colors.textPrimary, marginBottom: 10 },
  policyBullet: { flexDirection: 'row', gap: 10, marginBottom: 8 },
  bulletDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: Colors.primary, marginTop: 6 },
  bulletTitle: { fontSize: FontSize.sm, fontWeight: FontWeight.semiBold, color: Colors.textPrimary },
  bulletDesc: { fontSize: FontSize.xs, color: Colors.textSecondary, marginTop: 2 },

  // Settings
  settingsContainer: { gap: Spacing.xl },
  settingsHeaderContainer: { gap: 4, marginBottom: Spacing.sm },
  settingsBreadcrumb: { fontSize: 10, fontWeight: '700', color: Colors.textSecondary, letterSpacing: 1 },
  settingsMainTitle: { fontSize: 28, fontWeight: '900', color: Colors.textPrimary },
  settingsSubtitle: { fontSize: FontSize.sm, color: Colors.textSecondary },
  settingsLayout: { flexDirection: 'row', gap: Spacing.xl, flexWrap: 'wrap' },
  settingsColumnLeft: { flex: 2, minWidth: Platform.OS === 'web' ? 280 : '100%', maxWidth: '100%', padding: 0, overflow: 'hidden' },
  settingsColumnRight: { flex: 1, minWidth: Platform.OS === 'web' ? 260 : '100%', maxWidth: '100%', padding: 0, overflow: 'hidden', height: 'auto', alignSelf: 'flex-start' },
  settingsCardHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: Spacing.lg },
  settingsCardTitle: { fontSize: FontSize.md, fontWeight: 'bold', color: Colors.textPrimary },
  configCardTitle: {
    fontSize: FontSize.md,
    fontWeight: 'bold',
    color: Colors.textPrimary,
  },

  // Publishing Queue styles
  dashboardContainer: { gap: Spacing.xl },
  dashboardHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16 },
  welcomeTitle: { fontSize: 24, fontWeight: FontWeight.bold, color: Colors.textPrimary },
  welcomeSubtitle: { fontSize: FontSize.sm, color: Colors.textSecondary, marginTop: 4 },
  periodBadge: { flexDirection: 'row', alignItems: 'center', backgroundColor: Colors.surface, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20, borderWidth: 1, borderColor: Colors.border },
  readyBadgeCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#F0FDF4', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: '#BBF7D0', gap: 8 },
  readyBadgeLabel: { fontSize: 11, fontWeight: FontWeight.bold, color: '#166534' },
  readyBadgeCount: { fontSize: 16, fontWeight: FontWeight.bold, color: '#16A34A' },
  tableCard: { padding: 0, overflow: 'hidden', borderWidth: 1, borderColor: Colors.border },
  tableHeaderRow: { flexDirection: 'row', backgroundColor: '#F8FAFC', paddingVertical: 12, paddingHorizontal: 20, borderBottomWidth: 1, borderBottomColor: Colors.border, gap: 12 },
  tableHeaderCell: { fontSize: 11, fontWeight: FontWeight.bold, color: Colors.textSecondary },
  cellFlex1: { flex: 1 },
  cellFlex2: { flex: 2 },
  alignCenter: { textAlign: 'center' as const, justifyContent: 'center' as const },
  alignRight: { textAlign: 'right' as const, justifyContent: 'flex-end' as const },
  thumbnailBg: { width: 36, height: 36, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  qualityScoreBadge: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FEF3C7', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 12 },
  qualityScoreText: { fontSize: 11, fontWeight: FontWeight.bold, color: '#B45309' },
  dateInputWrapper: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: Colors.border, borderRadius: 6, backgroundColor: Colors.surface, flex: 1 },
  dateTextInput: { flex: 1, fontSize: 11, paddingHorizontal: 8, paddingVertical: 6 },
  queueFooterRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16, backgroundColor: '#F8FAFC', borderTopWidth: 1, borderTopColor: Colors.border },
  statusLegend: { flexDirection: 'row', gap: 12, alignItems: 'center' },
  statusLegendTitle: { fontSize: FontSize.xs, fontWeight: FontWeight.bold, color: Colors.textSecondary },
  statusLegendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  statusDotLabel: { fontSize: FontSize.xs, color: Colors.textSecondary },
  footerActionBtnText: { fontSize: 11, fontWeight: FontWeight.bold, color: Colors.primary },
  settingsDivider: { height: 1, backgroundColor: Colors.border },
  profilePictureRow: { flexDirection: 'row', gap: Spacing.lg, padding: Spacing.lg, alignItems: 'center' },
  profileAvatarLarge: { width: 72, height: 72, borderRadius: 36, backgroundColor: '#0F172A', justifyContent: 'center', alignItems: 'center' },
  profileAvatarTextLarge: { color: '#fff', fontSize: 24, fontWeight: 'bold' },
  profilePictureInfo: { flex: 1, gap: 4 },
  profilePictureTitle: { fontSize: FontSize.sm, fontWeight: 'bold', color: Colors.textPrimary },
  profilePictureDesc: { fontSize: 11, color: Colors.textSecondary, marginBottom: 4 },
  profilePictureActions: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  uploadBtn: { backgroundColor: '#FFC72C', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 4 },
  uploadBtnText: { fontSize: 11, fontWeight: '700', color: '#0F172A' },
  removeBtn: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#DC2626', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 4 },
  removeBtnText: { fontSize: 11, fontWeight: '700', color: '#DC2626' },
  settingsFormGroup: { paddingHorizontal: Spacing.lg, marginBottom: Spacing.md, gap: 6 },
  settingsFormLabel: { fontSize: 10, fontWeight: '700', color: Colors.textSecondary, letterSpacing: 0.5 },
  settingsFormInput: { borderWidth: 1, borderColor: Colors.border, borderRadius: 4, paddingHorizontal: 12, paddingVertical: 10, fontSize: FontSize.sm, backgroundColor: '#fff' },
  settingsFormInputDisabled: { backgroundColor: '#F9FAFB', color: Colors.textSecondary },
  saveDetailsBtn: { backgroundColor: '#0F172A', margin: Spacing.lg, paddingVertical: 12, borderRadius: 4, alignItems: 'center' },
  saveDetailsBtnText: { color: '#fff', fontSize: FontSize.sm, fontWeight: '700' },

  // ── Profile Modal Styles (Wide Layout, No Scroll) ──
  profileModalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center' },
  wideModalCard: { backgroundColor: '#fff', borderRadius: 16, overflow: 'hidden', shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 32, elevation: 16, display: 'flex', flexDirection: 'column' },
  wideModalHeader: { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: '#0F172A', paddingHorizontal: 24, paddingVertical: 18 },
  wideModalAvatar: { width: 44, height: 44, borderRadius: 22, justifyContent: 'center', alignItems: 'center', overflow: 'hidden' },
  wideModalAvatarText: { fontSize: 15, fontWeight: '800' },
  wideModalTitle: { fontSize: 16, fontWeight: '700', color: '#fff' },
  wideModalSubtitle: { fontSize: 11, fontWeight: '500', color: Colors.textMuted, marginTop: 1 },
  wideModalCloseBtn: { width: 30, height: 30, borderRadius: 15, backgroundColor: 'rgba(255,255,255,0.12)', justifyContent: 'center', alignItems: 'center' },
  wideModalBody: { flexDirection: 'row' },
  wideModalColumn: { flex: 1, paddingHorizontal: 10 },
  wideModalColumnRight: { borderLeftWidth: 1, borderLeftColor: Colors.border, paddingLeft: 16 },
  wideModalSection: { marginBottom: 18 },
  wideSectionTitle: { fontSize: 12, fontWeight: '700', color: Colors.textPrimary, letterSpacing: 0.5, textTransform: 'uppercase', marginBottom: 10, paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: Colors.background },
  wideFieldRow: { flexDirection: 'row', gap: 10, marginBottom: 10 },
  wideFieldHalf: { flex: 1, minWidth: 0 },
  wideFieldFull: { flex: 1 },
  wideFieldLabel: { fontSize: 10, fontWeight: '700', color: Colors.textSecondary, letterSpacing: 0.5, textTransform: 'uppercase', marginBottom: 4 },
  wideFieldInput: { borderWidth: 1, borderColor: Colors.border, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13, color: Colors.textPrimary, backgroundColor: '#F9FAFB', outlineStyle: 'none' } as any,
  wideFieldSelect: { height: 36, fontSize: 12, borderRadius: 6, borderWidth: 1, borderColor: Colors.border, backgroundColor: '#F9FAFB', color: Colors.textPrimary, paddingLeft: 8, width: '100%', outlineStyle: 'none' } as any,
  wideFormHint: { fontSize: 10, color: Colors.textMuted, marginBottom: 10, marginTop: -4 },
  widePasswordWrapper: { flexDirection: 'row', borderWidth: 1, borderColor: Colors.border, borderRadius: 6, backgroundColor: '#F9FAFB', alignItems: 'center' },
  widePasswordInput: { flex: 1, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13, color: Colors.textPrimary, outlineStyle: 'none' } as any,
  widePasswordToggle: { padding: 6 },
  wideStatusRow: { flexDirection: 'row', gap: 8 },
  wideStatusToggle: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 6, borderWidth: 1.5, borderColor: Colors.border, backgroundColor: '#F9FAFB' },
  wideStatusActive: { backgroundColor: '#16A34A', borderColor: '#16A34A' },
  wideStatusInactive: { backgroundColor: '#DC2626', borderColor: '#DC2626' },
  wideStatusDot: { width: 7, height: 7, borderRadius: 3.5 },
  wideStatusText: { fontSize: 11, fontWeight: '600', color: Colors.textPrimary },
  wideModalFooter: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, paddingHorizontal: 24, paddingVertical: 14, borderTopWidth: 1, borderTopColor: Colors.background, marginTop: 4 },
  wideCancelBtn: { paddingHorizontal: 18, paddingVertical: 9, borderRadius: 8, backgroundColor: Colors.background },
  wideCancelBtnText: { fontSize: 13, fontWeight: '600', color: Colors.textPrimary },
  wideSaveBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 18, paddingVertical: 9, borderRadius: 8, backgroundColor: '#0F172A' },
  wideSaveBtnText: { fontSize: 13, fontWeight: '600', color: '#fff' },

  // ── Toast Notification Styles ──
  toastContainer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 99999,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 16,
    paddingHorizontal: 20,
  },
  toastInner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minWidth: 340,
    maxWidth: 520,
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderRadius: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 12,
    elevation: 10,
  },
  toastSuccess: {
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#BBF7D0',
  },
  toastError: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
  },
  toastWarning: {
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  toastContent: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
  },
  toastText: {
    fontSize: 14,
    fontWeight: '500',
    flex: 1,
  },
  toastClose: {
    padding: 4,
    marginLeft: 12,
  },

  // Policy Rules Redesign Styles
  wideModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  policyRulesContainer: {
    gap: 24,
  },
  policyHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 16,
  },
  policyMainTitle: {
    fontSize: 22,
    fontWeight: '900',
    color: Colors.textPrimary,
    letterSpacing: 0.5,
  },
  policySubTitle: {
    fontSize: 13,
    color: Colors.textSecondary,
    marginTop: 2,
  },
  policyHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flexWrap: 'wrap',
  },
  editRulesBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1.5,
    borderColor: '#7C3AED',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: Colors.surface,
  },
  editRulesBtnText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#7C3AED',
    letterSpacing: 0.5,
  },
  policySearchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 8,
    paddingHorizontal: 14,
    height: 38,
    minWidth: 220,
  },
  policySearchInput: {
    flex: 1,
    fontSize: 13,
    color: Colors.textPrimary,
    outlineStyle: 'none',
  } as any,
  policySectionBlock: {
    gap: 14,
  },
  policySectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  policyNumberBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.25)',
  },
  policyNumberBadgeText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '900',
  },
  policySectionTitleText: {
    fontSize: 17,
    fontWeight: '800',
    color: Colors.textPrimary,
  },
  policyStatementCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 16,
    padding: 20,
    borderRadius: 12,
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    width: '100%',
  },
  policyStatementTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.textPrimary,
    marginBottom: 4,
  },
  policyStatementBody: {
    fontSize: 13.5,
    color: Colors.textSecondary,
    lineHeight: 21,
  },
  policyGridRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 16,
    width: '100%',
    alignItems: 'stretch',
  },
  policyGridCard: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 280,
    minWidth: 260,
    maxWidth: '100%',
    padding: 18,
    borderRadius: 12,
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
    gap: 10,
  },
  policyCardIconSquare: {
    width: 32,
    height: 32,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  policyCardTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.textPrimary,
    flex: 1,
  },
  policyCardAccentBar: {
    height: 3,
    width: 28,
    borderRadius: 1.5,
    marginVertical: 4,
  },
  policyCardDesc: {
    fontSize: 12.5,
    color: Colors.textSecondary,
    lineHeight: 18,
  },
  policySimpleContentBox: {
    padding: 14,
  },
  policySimpleContentText: {
    fontSize: 13,
    color: Colors.textSecondary,
  },

  // Editing Mode Styles
  editingModeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#F3E8FF',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#DDD6FE',
  },
  editingModeBadgeText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#7C3AED',
  },
  editingModeSubText: {
    fontSize: 12,
    color: Colors.textSecondary,
  },
  cancelEditBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1.5,
    borderColor: '#7C3AED',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: Colors.surface,
  },
  cancelEditBtnText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#7C3AED',
    letterSpacing: 0.5,
  },
  saveChangesBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#7C3AED',
  },
  saveChangesBtnText: {
    fontSize: 12,
    fontWeight: '800',
    color: Colors.surface,
    letterSpacing: 0.5,
  },
  policyMiniToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#F9FAFB',
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    alignSelf: 'flex-start',
  },
  toolbarFormatBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 4,
  },
  toolbarFormatBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: Colors.textPrimary,
  },
  toolbarDivider: {
    width: 1,
    height: 12,
    backgroundColor: Colors.border,
    marginHorizontal: 4,
  },
  toolbarIconBtn: {
    paddingHorizontal: 4,
    paddingVertical: 2,
    borderRadius: 4,
  },
  toolbarTextBtn: {
    fontSize: 12,
    color: Colors.textPrimary,
  },
  policyInlineTitleInput: {
    flex: 1,
    fontSize: 14,
    fontWeight: '700',
    color: Colors.textPrimary,
    borderBottomWidth: 1,
    borderBottomColor: '#7C3AED',
    paddingVertical: 2,
    outlineStyle: 'none',
  } as any,
  policyInlineInputGrid: {
    fontSize: 12,
    color: Colors.textPrimary,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 6,
    padding: 8,
    minHeight: 60,
    backgroundColor: Colors.surface,
    textAlignVertical: 'top',
    outlineStyle: 'none',
  } as any,
  policyInlineInputMultiline: {
    fontSize: 13,
    color: Colors.textPrimary,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 6,
    padding: 10,
    minHeight: 80,
    backgroundColor: Colors.surface,
    textAlignVertical: 'top',
    outlineStyle: 'none',
    marginTop: 8,
  } as any,
});
