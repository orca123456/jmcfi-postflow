import React, { useEffect, useMemo, useState } from 'react';
import { Modal, View, Text, StyleSheet, TouchableOpacity, ScrollView, Image, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

export interface ComplianceCriterionCheck {
  passed?: boolean;
  score?: number;
  weight?: number;
  weighted_points?: number;
  reason?: string;
  issues?: string[];
  suggestions?: string[];
}

export interface ComplianceScoringBasis {
  method?: string;
  weights?: Record<string, number>;
  formula?: string;
  calculation?: string;
  exact_total?: number;
  rounded_score?: number;
  status_reason?: string;
  thresholds?: {
    compliant?: string;
    needs_review?: string;
    non_compliant?: string;
  };
}

interface ComplianceResultModalProps {
  visible: boolean;
  onClose: () => void;
  score: number;
  status: string;
  analysisLogic: string;
  checks?: Record<string, ComplianceCriterionCheck>;
  scoringBasis?: ComplianceScoringBasis | null;
  suggestedCaption?: string | null;
  onApplySuggestedCaption?: (caption: string) => void;
}

const CRITERIA_META = [
  {
    key: 'accuracy',
    label: 'Accuracy',
    weight: 20,
    icon: 'shield-checkmark-outline',
    focus: 'Factual claims, dates, names, and verifiable details',
  },
  {
    key: 'completeness',
    label: 'Completeness',
    weight: 20,
    icon: 'list-outline',
    focus: 'Essential event/post details (who, what, when, where, why)',
  },
  {
    key: 'branding',
    label: 'Branding',
    weight: 20,
    icon: 'color-palette-outline',
    focus: 'Official JMCFI naming, institutional tone, and style guidelines',
  },
  {
    key: 'privacy',
    label: 'Privacy',
    weight: 20,
    icon: 'lock-closed-outline',
    focus: 'Data protection, student/staff privacy, and sensitive information',
  },
  {
    key: 'compliance',
    label: 'Policy Rules',
    weight: 20,
    icon: 'document-text-outline',
    focus: 'JMCFI posting policy rules, format, and platform appropriateness',
  },
] as const;

const formatPoints = (val: number): string => {
  const fixed = val.toFixed(2);
  return fixed.replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
};

const synthesizeReason = (label: string, score: number, issues: string[], suggestions: string[]): string => {
  if (issues.length > 0) {
    return `Scored ${score}% on ${label} because: ${issues.slice(0, 2).join(' ')}`;
  }
  if (score >= 90) {
    return `Scored ${score}% on ${label} — strongly satisfies JMCFI policy requirements with no major issues detected.`;
  }
  if (score >= 70) {
    const hint = suggestions[0] ? ` ${suggestions[0]}` : '';
    return `Scored ${score}% on ${label} — meets baseline JMCFI guidelines with minor room for improvement.${hint}`;
  }
  return `Scored ${score}% on ${label} — requires revision to meet JMCFI publication standards.`;
};

export const ComplianceResultModal: React.FC<ComplianceResultModalProps> = ({
  visible,
  onClose,
  score,
  status,
  analysisLogic,
  checks = {},
  scoringBasis = null,
  suggestedCaption,
  onApplySuggestedCaption,
}) => {
  const [isBreakdownExpanded, setIsBreakdownExpanded] = useState(true);
  const [expandedCriteria, setExpandedCriteria] = useState<Record<string, boolean>>({
    accuracy: true,
    completeness: true,
    branding: true,
    privacy: true,
    compliance: true,
  });

  useEffect(() => {
    if (visible) {
      setIsBreakdownExpanded(true);
      setExpandedCriteria({
        accuracy: true,
        completeness: true,
        branding: true,
        privacy: true,
        compliance: true,
      });
    }
  }, [visible]);

  const toggleCriterion = (key: string) => {
    setExpandedCriteria((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  // Compute exact, deterministic criteria breakdown and overall score basis
  const computedBreakdown = useMemo(() => {
    const items = CRITERIA_META.map((meta) => {
      const raw = checks?.[meta.key];
      if (!raw) return null;
      const numericScore = Math.max(0, Math.min(100, Math.round(Number(raw.score ?? (raw.passed ? 100 : 0)))));
      const weight = Number(raw.weight ?? scoringBasis?.weights?.[meta.key] ?? meta.weight);
      const weightedPoints =
        raw.weighted_points !== undefined
          ? Number(raw.weighted_points)
          : Math.round(numericScore * (weight / 100) * 100) / 100;
      const issues = Array.isArray(raw.issues) ? raw.issues.filter((i) => typeof i === 'string' && i.trim().length > 0) : [];
      const suggestions = Array.isArray(raw.suggestions)
        ? raw.suggestions.filter((s) => typeof s === 'string' && s.trim().length > 0)
        : [];
      const reason =
        typeof raw.reason === 'string' && raw.reason.trim().length > 0
          ? raw.reason.trim()
          : synthesizeReason(meta.label, numericScore, issues, suggestions);
      const passed = raw.passed ?? numericScore >= 70;

      return {
        ...meta,
        score: numericScore,
        weight,
        weightedPoints,
        passed,
        reason,
        issues,
        suggestions,
      };
    }).filter((item): item is NonNullable<typeof item> => item !== null);

    const totalWeight = items.reduce((sum, item) => sum + item.weight, 0);
    const exactTotal = items.reduce((sum, item) => sum + item.weightedPoints, 0);
    const roundedOverall =
      items.length > 0 && totalWeight > 0
        ? Math.max(0, Math.min(100, Math.round(totalWeight === 100 ? exactTotal : (exactTotal / totalWeight) * 100)))
        : Math.max(0, Math.min(100, Math.round(Number(score) || 0)));

    const hasCriterionBelowPass = items.some((i) => i.score < 70);
    const hasCriticalFailure = items.some((i) => (i.key === 'privacy' || i.key === 'compliance') && i.score < 50);

    let effectiveStatus = status;
    if (items.length > 0) {
      if (roundedOverall < 70 || hasCriticalFailure) {
        effectiveStatus = 'non_compliant';
      } else if (roundedOverall < 85 || hasCriterionBelowPass) {
        effectiveStatus = 'needs_review';
      } else {
        effectiveStatus = 'compliant';
      }
    }

    const formulaParts = items.map(
      (item) => `${item.label} (${item.score}% × ${item.weight}% = ${formatPoints(item.weightedPoints)})`
    );
    const calculationText =
      scoringBasis?.calculation ||
      (items.length > 0
        ? `${formulaParts.join(' + ')} = ${formatPoints(exactTotal)} → ${roundedOverall}%`
        : `${roundedOverall}%`);

    const statusReason =
      scoringBasis?.status_reason ||
      (effectiveStatus === 'compliant'
        ? `Score of ${roundedOverall}% meets the 85%–100% compliance threshold with all criteria ≥ 70%.`
        : effectiveStatus === 'needs_review'
        ? hasCriterionBelowPass && roundedOverall >= 85
          ? `Overall score is ${roundedOverall}%, but at least one criterion scored below 70% and requires review.`
          : `Score of ${roundedOverall}% falls in the 70%–84% review band (85%+ required for full compliance).`
        : hasCriticalFailure
        ? 'Flagged as Non-Compliant due to a critical Privacy or Policy Rules score below 50%.'
        : `Score of ${roundedOverall}% falls below the 70% minimum compliance threshold.`);

    return {
      items,
      overallScore: roundedOverall,
      exactTotal,
      effectiveStatus,
      method: scoringBasis?.method || 'Equal Weighted Average (5 Criteria × 20% each)',
      formula: scoringBasis?.formula || '(Accuracy + Completeness + Branding + Privacy + Policy Rules) ÷ 5',
      calculationText,
      statusReason,
      thresholds: {
        compliant: scoringBasis?.thresholds?.compliant || '85% – 100% (all criteria ≥ 70%)',
        needs_review: scoringBasis?.thresholds?.needs_review || '70% – 84% (or any criterion < 70%)',
        non_compliant: scoringBasis?.thresholds?.non_compliant || 'Below 70% (or Privacy/Policy Rules < 50%)',
      },
    };
  }, [checks, score, scoringBasis, status]);

  const activeStatus = computedBreakdown.effectiveStatus;
  const displayScore = computedBreakdown.overallScore;

  const getStatusColor = () => {
    switch (activeStatus) {
      case 'pass':
      case 'compliant':
        return '#10B981';
      case 'review_required':
      case 'needs_review':
        return '#F59E0B';
      case 'fail':
      case 'non_compliant':
        return '#EF4444';
      default:
        return '#6B7280';
    }
  };

  const getStatusText = () => {
    switch (activeStatus) {
      case 'pass':
      case 'compliant':
        return 'Compliant';
      case 'review_required':
      case 'needs_review':
        return 'Needs Review';
      case 'fail':
      case 'non_compliant':
        return 'Non-Compliant';
      default:
        return 'Unknown';
    }
  };

  const getStatusIcon = () => {
    switch (activeStatus) {
      case 'pass':
      case 'compliant':
        return 'checkmark-circle';
      case 'review_required':
      case 'needs_review':
        return 'warning';
      case 'fail':
      case 'non_compliant':
        return 'close-circle';
      default:
        return 'help-circle';
    }
  };

  const getScoreBandColor = (val: number) => {
    if (val >= 85) return '#10B981';
    if (val >= 70) return '#F59E0B';
    return '#EF4444';
  };

  const statusColor = getStatusColor();

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.modalContainer}>
          {/* Header */}
          <View style={styles.header}>
            <View style={styles.headerTitleContainer}>
              <View style={[styles.iconContainer, { padding: 0, backgroundColor: 'transparent' }]}>
                <Image
                  source={require('../../assets/images/jmc_logo.png')}
                  style={{ width: 28, height: 28 }}
                  resizeMode="contain"
                />
              </View>
              <Text style={styles.headerTitle}>JMCFI Policy Alignment</Text>
            </View>
            <TouchableOpacity onPress={onClose} style={[styles.closeBtn, { cursor: 'pointer' as any }]}>
              <Ionicons name="close" size={24} color="#6B7280" />
            </TouchableOpacity>
          </View>

          {/* Scrollable Content */}
          <ScrollView style={styles.content} showsVerticalScrollIndicator={false}>
            {/* Clickable Score & Status Banner */}
            <View style={styles.scoreSection}>
              <TouchableOpacity
                activeOpacity={0.82}
                onPress={() => setIsBreakdownExpanded((prev) => !prev)}
                accessibilityRole="button"
                accessibilityLabel="Toggle Policy Alignment score basis and criteria breakdown"
                style={[styles.scoreCircle, { borderColor: statusColor, cursor: 'pointer' as any }]}
              >
                <Text style={[styles.scoreText, { color: statusColor }]}>{displayScore}%</Text>
                <Text style={styles.scoreLabel}>Alignment</Text>
              </TouchableOpacity>

              <View style={styles.statusBadgeContainer}>
                <View style={[styles.statusBadge, { backgroundColor: statusColor + '18' }]}>
                  <Ionicons name={getStatusIcon() as any} size={16} color={statusColor} style={{ marginRight: 6 }} />
                  <Text style={[styles.statusBadgeText, { color: statusColor }]}>{getStatusText()}</Text>
                </View>

                <TouchableOpacity
                  activeOpacity={0.75}
                  onPress={() => setIsBreakdownExpanded((prev) => !prev)}
                  style={[styles.toggleBasisBtn, { cursor: 'pointer' as any }]}
                >
                  <Ionicons
                    name="analytics-outline"
                    size={13}
                    color="#4D027D"
                    style={{ marginRight: 5 }}
                  />
                  <Text style={styles.toggleBasisText}>
                    {isBreakdownExpanded ? 'Hide Score Basis & Criteria Breakdown' : 'Click to View Score Basis & Criteria Breakdown'}
                  </Text>
                  <Ionicons
                    name={isBreakdownExpanded ? 'chevron-up' : 'chevron-down'}
                    size={14}
                    color="#4D027D"
                    style={{ marginLeft: 4 }}
                  />
                </TouchableOpacity>
              </View>
            </View>

            {/* Expandable Overall Score Basis + Criteria Breakdown */}
            {isBreakdownExpanded && computedBreakdown.items.length > 0 && (
              <>
                {/* Overall Percentage Basis Card */}
                <View style={styles.basisCard}>
                  <View style={styles.basisHeaderRow}>
                    <Ionicons name="calculator-outline" size={16} color="#4D027D" />
                    <Text style={styles.basisCardTitle}>How {displayScore}% Alignment Was Calculated</Text>
                  </View>

                  <Text style={styles.basisReasonText}>{computedBreakdown.statusReason}</Text>

                  <View style={styles.basisFormulaBox}>
                    <Text style={styles.basisMetaLabel}>METHOD & FORMULA</Text>
                    <Text style={styles.basisMetaValue}>{computedBreakdown.method}</Text>
                    <Text style={styles.basisFormulaText}>{computedBreakdown.formula}</Text>
                    <View style={styles.basisDivider} />
                    <Text style={styles.basisMetaLabel}>EXACT COMPUTATION</Text>
                    <Text style={styles.basisCalculationText}>{computedBreakdown.calculationText}</Text>
                  </View>

                  {/* Threshold Bands */}
                  <View style={styles.thresholdRow}>
                    <View
                      style={[
                        styles.thresholdPill,
                        (activeStatus === 'compliant' || activeStatus === 'pass') && styles.thresholdPillActiveGreen,
                      ]}
                    >
                      <View style={[styles.thresholdDot, { backgroundColor: '#10B981' }]} />
                      <Text style={styles.thresholdText}>85–100% Compliant</Text>
                    </View>
                    <View
                      style={[
                        styles.thresholdPill,
                        (activeStatus === 'needs_review' || activeStatus === 'review_required') && styles.thresholdPillActiveAmber,
                      ]}
                    >
                      <View style={[styles.thresholdDot, { backgroundColor: '#F59E0B' }]} />
                      <Text style={styles.thresholdText}>70–84% Needs Review</Text>
                    </View>
                    <View
                      style={[
                        styles.thresholdPill,
                        (activeStatus === 'non_compliant' || activeStatus === 'fail') && styles.thresholdPillActiveRed,
                      ]}
                    >
                      <View style={[styles.thresholdDot, { backgroundColor: '#EF4444' }]} />
                      <Text style={styles.thresholdText}>&lt;70% Non-Compliant</Text>
                    </View>
                  </View>
                </View>

                {/* Detailed Criteria Breakdown */}
                <View style={{ marginBottom: 20 }}>
                  <View style={styles.sectionHeaderRow}>
                    <Text style={styles.analysisTitle}>Criteria Breakdown (5 × 20%)</Text>
                    <Text style={styles.sectionHint}>Tap any criterion to toggle details</Text>
                  </View>

                  <View style={styles.criteriaGrid}>
                    {computedBreakdown.items.map((crit) => {
                      const itemColor = getScoreBandColor(crit.score);
                      const isOpen = Boolean(expandedCriteria[crit.key]);
                      return (
                        <View key={crit.key} style={styles.criteriaCard}>
                          <TouchableOpacity
                            activeOpacity={0.75}
                            onPress={() => toggleCriterion(crit.key)}
                            style={[styles.criteriaItem, { cursor: 'pointer' as any }]}
                          >
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
                              <View style={[styles.criteriaIconBadge, { backgroundColor: itemColor + '16' }]}>
                                <Ionicons name={crit.icon as any} size={15} color={itemColor} />
                              </View>
                              <View style={{ flex: 1 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                  <Text style={styles.criteriaLabel}>{crit.label}</Text>
                                  <View style={styles.weightBadge}>
                                    <Text style={styles.weightBadgeText}>{crit.weight}% weight</Text>
                                  </View>
                                </View>
                                <Text style={styles.criteriaContributionText}>
                                  Contributes {formatPoints(crit.weightedPoints)} / {crit.weight} pts
                                </Text>
                              </View>
                            </View>

                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                              <Ionicons
                                name={crit.passed ? 'checkmark-circle' : 'alert-circle'}
                                size={16}
                                color={itemColor}
                              />
                              <Text style={{ fontSize: 13, fontWeight: '800', color: itemColor }}>
                                {crit.score}%
                              </Text>
                              <Ionicons
                                name={isOpen ? 'chevron-up' : 'chevron-down'}
                                size={15}
                                color="#9CA3AF"
                              />
                            </View>
                          </TouchableOpacity>

                          {/* Score progress bar */}
                          <View style={styles.progressTrack}>
                            <View
                              style={[
                                styles.progressFill,
                                { width: `${crit.score}%` as any, backgroundColor: itemColor },
                              ]}
                            />
                          </View>

                          {/* Per-Criterion Description, Issues & Suggestions */}
                          {isOpen && (
                            <View style={styles.criteriaDetailBox}>
                              <Text style={styles.criteriaReasonText}>{crit.reason}</Text>

                              {crit.issues.length > 0 && (
                                <View style={styles.detailGroup}>
                                  <Text style={styles.detailIssuesHeading}>Deduction / Issues Found</Text>
                                  {crit.issues.map((issue, idx) => (
                                    <View key={idx} style={styles.bulletRow}>
                                      <Ionicons
                                        name="alert-circle-outline"
                                        size={13}
                                        color="#D97706"
                                        style={{ marginTop: 2 }}
                                      />
                                      <Text style={styles.detailIssueText}>{issue}</Text>
                                    </View>
                                  ))}
                                </View>
                              )}

                              {crit.suggestions.length > 0 && (
                                <View style={styles.detailGroup}>
                                  <Text style={styles.detailSuggestionHeading}>How to Improve</Text>
                                  {crit.suggestions.map((suggestion, idx) => (
                                    <View key={idx} style={styles.bulletRow}>
                                      <Ionicons
                                        name="bulb-outline"
                                        size={13}
                                        color="#2563EB"
                                        style={{ marginTop: 2 }}
                                      />
                                      <Text style={styles.detailSuggestionText}>{suggestion}</Text>
                                    </View>
                                  ))}
                                </View>
                              )}
                            </View>
                          )}
                        </View>
                      );
                    })}
                  </View>
                </View>
              </>
            )}

            {/* AI Analysis Logic */}
            <Text style={styles.analysisTitle}>AI Findings & Guidance</Text>
            <View style={styles.analysisScrollContainer}>
              <Text style={styles.analysisText}>
                {analysisLogic || 'No specific compliance issues identified.'}
              </Text>
            </View>

            {/* Suggested Caption Action (if provided) */}
            {suggestedCaption && onApplySuggestedCaption && (
              <View style={styles.suggestedCaptionCard}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                  <Ionicons name="sparkles" size={15} color="#2563EB" />
                  <Text style={{ fontSize: 13, fontWeight: '700', color: '#1E40AF' }}>AI Suggested Refinement</Text>
                </View>
                <Text style={{ fontSize: 12, color: '#374151', lineHeight: 18, marginBottom: 10 }}>
                  {suggestedCaption}
                </Text>
                <TouchableOpacity
                  style={styles.applyBtn}
                  onPress={() => onApplySuggestedCaption(suggestedCaption)}
                  activeOpacity={0.8}
                >
                  <Ionicons name="color-wand-outline" size={14} color="#FFFFFF" style={{ marginRight: 6 }} />
                  <Text style={styles.applyBtnText}>Apply Refinement to Caption</Text>
                </TouchableOpacity>
              </View>
            )}
          </ScrollView>

          {/* Footer */}
          <View style={styles.footer}>
            <TouchableOpacity style={[styles.okButton, { cursor: 'pointer' as any }]} onPress={onClose} activeOpacity={0.85}>
              <Text style={styles.okButtonText}>Got it</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalContainer: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    borderWidth: 2,
    borderColor: '#4D027D',
    width: '100%',
    maxWidth: 560,
    maxHeight: '92%',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.15,
    shadowRadius: 20,
    elevation: 10,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
  },
  headerTitleContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  iconContainer: {
    backgroundColor: '#EFF6FF',
    padding: 6,
    borderRadius: 8,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: '#1E3A8A',
  },
  closeBtn: {
    padding: 4,
  },
  content: {
    padding: 20,
  },
  scoreSection: {
    alignItems: 'center',
    marginBottom: 18,
  },
  scoreCircle: {
    width: 108,
    height: 108,
    borderRadius: 54,
    borderWidth: 5,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 12,
    backgroundColor: '#FAFAFA',
  },
  scoreText: {
    fontSize: 28,
    fontWeight: '800',
  },
  scoreLabel: {
    fontSize: 10,
    color: '#6B7280',
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginTop: 2,
  },
  statusBadgeContainer: {
    alignItems: 'center',
    gap: 8,
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 20,
  },
  statusBadgeText: {
    fontWeight: '700',
    fontSize: 13,
  },
  toggleBasisBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#F5F3FF',
    borderWidth: 1,
    borderColor: '#DDD6FE',
  },
  toggleBasisText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#4D027D',
  },
  basisCard: {
    backgroundColor: '#FAF5FF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E9D5FF',
    padding: 14,
    marginBottom: 18,
  },
  basisHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 6,
  },
  basisCardTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#4D027D',
  },
  basisReasonText: {
    fontSize: 12.5,
    lineHeight: 18,
    color: '#374151',
    marginBottom: 10,
  },
  basisFormulaBox: {
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#EDE9FE',
    padding: 10,
    marginBottom: 10,
  },
  basisMetaLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: '#6B7280',
    letterSpacing: 0.6,
    marginBottom: 2,
  },
  basisMetaValue: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1F2937',
  },
  basisFormulaText: {
    fontSize: 11.5,
    color: '#4B5563',
    marginTop: 2,
  },
  basisDivider: {
    height: 1,
    backgroundColor: '#F3F4F6',
    marginVertical: 8,
  },
  basisCalculationText: {
    fontSize: 11.5,
    lineHeight: 17,
    fontWeight: '600',
    color: '#4D027D',
  },
  thresholdRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  thresholdPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  thresholdPillActiveGreen: {
    backgroundColor: '#ECFDF5',
    borderColor: '#10B981',
  },
  thresholdPillActiveAmber: {
    backgroundColor: '#FFFBEB',
    borderColor: '#F59E0B',
  },
  thresholdPillActiveRed: {
    backgroundColor: '#FEF2F2',
    borderColor: '#EF4444',
  },
  thresholdDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  thresholdText: {
    fontSize: 10.5,
    fontWeight: '600',
    color: '#374151',
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  sectionHint: {
    fontSize: 11,
    color: '#9CA3AF',
  },
  analysisTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#4B5563',
    marginBottom: 8,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  criteriaGrid: {
    gap: 10,
  },
  criteriaCard: {
    backgroundColor: '#F9FAFB',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    padding: 10,
  },
  criteriaItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  criteriaIconBadge: {
    width: 28,
    height: 28,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  criteriaLabel: {
    fontSize: 13,
    color: '#111827',
    fontWeight: '700',
  },
  weightBadge: {
    backgroundColor: '#EDE9FE',
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 999,
  },
  weightBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#5B21B6',
  },
  criteriaContributionText: {
    fontSize: 11,
    color: '#6B7280',
    marginTop: 1,
  },
  progressTrack: {
    height: 5,
    borderRadius: 999,
    backgroundColor: '#E5E7EB',
    overflow: 'hidden',
    marginTop: 8,
  },
  progressFill: {
    height: '100%',
    borderRadius: 999,
  },
  criteriaDetailBox: {
    marginTop: 9,
    paddingTop: 9,
    borderTopWidth: 1,
    borderTopColor: '#E5E7EB',
    gap: 6,
  },
  criteriaReasonText: {
    fontSize: 12,
    lineHeight: 18,
    color: '#374151',
  },
  detailGroup: {
    marginTop: 2,
    gap: 3,
  },
  detailIssuesHeading: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#B45309',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  detailSuggestionHeading: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#1D4ED8',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  bulletRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 5,
  },
  detailIssueText: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 16.5,
    color: '#92400E',
  },
  detailSuggestionText: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 16.5,
    color: '#1E40AF',
  },
  analysisScrollContainer: {
    backgroundColor: '#F9FAFB',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    padding: 14,
    marginBottom: 16,
  },
  analysisText: {
    fontSize: 13,
    lineHeight: 20,
    color: '#374151',
  },
  suggestedCaptionCard: {
    backgroundColor: '#EFF6FF',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#BFDBFE',
    padding: 12,
    marginBottom: 16,
  },
  applyBtn: {
    backgroundColor: '#1E3A8A',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    borderRadius: 6,
    ...(Platform.OS === 'web' ? { cursor: 'pointer' } : {}),
  } as any,
  applyBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  footer: {
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderTopWidth: 1,
    borderTopColor: '#F3F4F6',
    backgroundColor: '#F9FAFB',
    alignItems: 'flex-end',
  },
  okButton: {
    backgroundColor: '#1E3A8A',
    paddingHorizontal: 22,
    paddingVertical: 9,
    borderRadius: 8,
  },
  okButtonText: {
    color: '#ffffff',
    fontWeight: '600',
    fontSize: 14,
  },
});
