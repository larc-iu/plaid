import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { Info, Layers, FileText, Languages, List, BookOpen, Check } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { cn } from '@ui/lib/utils';
import { useDocumentTitle } from '@ui/hooks/useDocumentTitle.js';
import { useUnsavedGuard } from '@ui/hooks/useUnsavedDraft.js';
import { Breadcrumb } from '@ui/components/shared/Breadcrumb.jsx';

// Step components
import { BasicInfoStep } from './setup/BasicInfoStep';
import { LayerSelectionStep } from './setup/LayerSelectionStep';
import { DocumentMetadataStep } from './setup/DocumentMetadataStep';
import { OrthographiesStep } from './setup/OrthographiesStep';
import { FieldsStep } from './setup/FieldsStep';
import { VocabularyStep } from './setup/VocabularyStep';
import { ConfirmationStep } from './setup/ConfirmationStep';
import { FORM_PAGE_WIDTH } from '@ui/lib/pageWidth.js';
import { TYPE } from '@ui/lib/typeScale.js';
import { Panel } from './ImportPanels.jsx';
import { useMaintainersOnly } from './useMaintainersOnly.js';
import { UnfinishedImportScreen } from './UnfinishedImport.jsx';
import { readImportState } from '@/domain/igtConfig';
import { t } from '@ui/lib/i18n.js';

export const ProjectSetup = () => {
  useDocumentTitle(t('Project setup'));
  const { projectId } = useParams();
  const { client } = useAuth();

  const [currentStep, setCurrentStep] = useState(0);
  // What the Confirmation step's presses made so far, kept over a step back.
  const made = useRef({ projectId: null, mints: {} }).current;
  // The setup is running. No step is left meanwhile: a second press would run
  // beside the first and make its layers twice.
  const [isExecuting, setIsExecuting] = useState(false);
  const [setupData, setSetupData] = useState({
    // Will accumulate all setup configuration here
    basicInfo: {},
    layerSelection: {},
    documentMetadata: {},
    orthographies: {},
    fields: {},
    vocabulary: {},
  });

  // Helper function to convert step ID to camelCase data key
  const stepIdToDataKey = (stepId) => {
    // Convert kebab-case to camelCase
    return stepId.replace(/-([a-z])/g, (g) => g[1].toUpperCase());
  };

  // For /projects/new, projectId will be undefined
  // For /projects/:projectId/setup, projectId will be the actual ID
  const isNewProject = !projectId || projectId === 'new';

  // Setting up a project that exists is its maintainers' work. The wizard
  // waits for the project, so a reader who came by address never sees it.
  const [project, setProject] = useState(null);
  const [loadError, setLoadError] = useState(false);
  useEffect(() => {
    if (isNewProject) return undefined;
    let cancelled = false;
    client.projects
      .get(projectId)
      .then((p) => !cancelled && setProject(p))
      .catch((err) => {
        console.error('Could not load the project:', err);
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [client, projectId, isNewProject]);
  const allowed = useMaintainersOnly(projectId, project);

  const steps = [
    ...(isNewProject
      ? [
          {
            id: 'basic-info',
            title: t('Basic information'),
            icon: Info,
            component: BasicInfoStep,
          },
        ]
      : []),
    ...(!isNewProject
      ? [
          {
            id: 'layer-selection',
            title: t('Text layer'),
            icon: Layers,
            component: LayerSelectionStep,
          },
        ]
      : []),
    {
      id: 'document-metadata',
      title: t('Document metadata'),
      icon: FileText,
      component: DocumentMetadataStep,
    },
    {
      id: 'orthographies',
      title: t('Orthographies'),
      icon: Languages,
      component: OrthographiesStep,
    },
    {
      id: 'fields',
      title: t('Fields'),
      icon: List,
      component: FieldsStep,
    },
    {
      id: 'vocabulary',
      title: t('Vocabulary'),
      icon: BookOpen,
      component: VocabularyStep,
    },
    {
      id: 'confirmation',
      title: t('Confirmation'),
      icon: Check,
      component: ConfirmationStep,
    },
  ];

  // A new step puts focus on its heading, where reading it starts. Next,
  // Previous and Enter in a field all change the step, and the button that was
  // pressed may be gone (the last step has no Next).
  const stepHeading = useRef(null);
  const stepBody = useRef(null);
  const shownStep = useRef(currentStep);
  useEffect(() => {
    if (shownStep.current === currentStep) return;
    shownStep.current = currentStep;
    // A step that puts the caret in its own field (Basic information) keeps it.
    if (stepBody.current?.contains(document.activeElement)) return;
    stepHeading.current?.focus({ preventScroll: true });
  }, [currentStep]);

  const currentStepData = steps[currentStep];
  const StepComponent = currentStepData.component;

  // Every way off a step goes through here: a name typed into a step's Add box
  // and not added goes with the step, so leaving asks first.
  const guardLeaving = useUnsavedGuard();
  const goToStep = async (index) => {
    if (index < 0 || index >= steps.length || !(await guardLeaving())) return;
    setCurrentStep(index);
  };
  const handleNext = () => goToStep(currentStep + 1);
  const handlePrevious = () => goToStep(currentStep - 1);

  const updateSetupData = (stepKey, data) => {
    setSetupData((prev) => ({
      ...prev,
      [stepKey]: data,
    }));
  };

  // Check if current step is valid for progression
  const isCurrentStepValid = () => {
    const currentStepData = steps[currentStep];
    const StepComponent = currentStepData.component;
    const stepKey = stepIdToDataKey(currentStepData.id);
    const stepData = setupData[stepKey];

    // If the step component has a validation function, use it
    if (StepComponent.isValid) {
      return StepComponent.isValid(stepData);
    }

    // Default to valid if no validation function
    return true;
  };

  if (!isNewProject && allowed !== true) {
    return (
      <div className={FORM_PAGE_WIDTH}>
        {loadError && <Panel tone="error" title={t('This project could not be loaded.')} />}
      </div>
    );
  }

  // A project whose import did not finish does not open, this screen included.
  if (!isNewProject && readImportState(project?.config)) {
    return <UnfinishedImportScreen client={client} project={project} />;
  }

  return (
    <div className={FORM_PAGE_WIDTH}>
      <div className="flex flex-col gap-8">
        <Breadcrumb
          items={
            isNewProject
              ? [
                  { label: t('Projects'), to: '/projects', fixed: true },
                  { label: t('New project'), to: '/projects/new', fixed: true },
                ]
              : [{ label: t('Projects'), to: '/projects', fixed: true }]
          }
        />

        <div>
          <h1 className={TYPE.page}>
            {isNewProject ? t('Start from scratch') : t('Project setup')}
          </h1>
          <p className="text-sm text-muted-foreground">
            {isNewProject
              ? t('Set up a new Plaid IGT project.')
              : t('Set this project up for Plaid IGT.')}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-6 md:grid-cols-12">
          <div className="md:col-span-3">
            <div className="rounded-lg border bg-card p-4">
              <ol className="flex flex-col gap-3">
                {steps.map((step, index) => {
                  // Completed steps are real links back (revisit + edit); the
                  // current and future steps are inert labels (forward
                  // navigation goes through Next so validation runs).
                  const done = index < currentStep && !isExecuting;
                  return (
                    <li key={step.id} className="flex items-center gap-2 text-sm">
                      <button
                        type="button"
                        disabled={!done}
                        onClick={() => goToStep(index)}
                        className={cn(
                          'flex items-center gap-2 text-left',
                          done ? 'cursor-pointer hover:underline' : 'cursor-default',
                        )}
                        aria-current={index === currentStep ? 'step' : undefined}
                      >
                        <span
                          className={cn(
                            'flex h-6 w-6 items-center justify-center rounded-full border text-xs',
                            index <= currentStep
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-muted text-muted-foreground',
                          )}
                        >
                          <step.icon className="h-3.5 w-3.5" />
                        </span>
                        <span className={cn(index === currentStep && 'font-medium')}>
                          {step.title}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </div>
          </div>

          <div className="md:col-span-9">
            <div className="rounded-lg border bg-card p-6">
              <div className="flex flex-col gap-6">
                <div>
                  <h2
                    ref={stepHeading}
                    tabIndex={-1}
                    className="text-lg font-semibold focus:outline-none"
                  >
                    {currentStepData.title}
                  </h2>
                </div>

                <div ref={stepBody}>
                  <StepComponent
                    data={setupData[stepIdToDataKey(currentStepData.id)]}
                    onDataChange={(data) =>
                      updateSetupData(stepIdToDataKey(currentStepData.id), data)
                    }
                    setupData={setupData}
                    onNext={() => {
                      if (isCurrentStepValid()) handleNext();
                    }}
                    isNewProject={isNewProject}
                    projectId={projectId}
                    client={client}
                    onPrevious={handlePrevious}
                    made={made}
                    isExecuting={isExecuting}
                    setIsExecuting={setIsExecuting}
                  />
                </div>

                {/* The last step draws Previous itself, beside its own
                    commit button, so the two sit on one row. */}
                {currentStep < steps.length - 1 && (
                  <div className="flex items-center justify-between gap-2 pt-4">
                    <Button variant="outline" onClick={handlePrevious} disabled={currentStep === 0}>
                      {t('Previous')}
                    </Button>

                    {/* No Next on the last step. It used to render there,
                    permanently greyed, in the bottom-right corner five steps
                    had trained the eye on, while the real commit button sat in
                    its own row above the footer. The first read of that is
                    that the wizard is stuck. */}
                    <Button onClick={handleNext} disabled={!isCurrentStepValid()}>
                      {t('Next')}
                    </Button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
